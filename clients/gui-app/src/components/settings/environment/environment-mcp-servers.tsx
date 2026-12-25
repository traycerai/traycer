import { AddToTeamButton } from "./add-to-team-button";
import {
  useRereadAfterAddToTeam,
  useRereadOnReturn,
} from "@/hooks/environment/use-reread-after-add-to-team";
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
import { DiffersOnLink } from "./environment-host-controls";
import {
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
import { GitlabProjects } from "./gitlab-projects";
import { connectorCatalogueName } from "@traycer/protocol/environment/connector-catalogue";
import { useConfigurationKey } from "@/components/settings/environment/use-configuration-key";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Trash2 } from "lucide-react";
import { ConnectorMark } from "@/components/settings/environment/connector-mark";
import {
  CONNECTOR_CATALOGUE,
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
  type ConnectorCatalogueEntry,
} from "@traycer/protocol/environment/connector-catalogue";
import {
  connectorShownAccount,
  isManagedElsewhere,
  ownedCatalogueId,
  reconnectConnectStep,
  sameInstallSnapshot,
  unifiedConnectStep,
} from "./connector-selection";
import { connectFromSettings } from "./unified-connector-connect";
import type { ConnectorReconnect } from "./use-connector-reconnect";
import { useConnectorReturn } from "./use-connector-return";
import {
  ConnectorReturnCancel,
  ConnectorReturnControls,
} from "./connector-return-controls";
import {
  type ConnectorPress,
  type ReturnView,
  connectorKey,
  dismissFailedReturn,
  returnView,
  selectConnectorReturn,
  settingsCancellations,
  subscribeReturns,
  withdrawGithubRelink,
} from "./connector-return-broker";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import {
  invalidateBotConnectorSettings,
  useDirectConnectorDisconnect,
} from "@/hooks/environment/use-direct-connector-action";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  useConnectorServices,
  useRenderedConnectorServicesRead,
  type ConnectorServicesFencedRead,
  type ConnectorServicesResult,
} from "@/hooks/environment/use-connector-services";
import type { McpListData } from "@/hooks/providers/native-response-map";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type { EnvironmentConfigurationWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  GITHUB_ACCOUNT_COPY,
  connectorServiceConnection,
  githubAccountStart,
  githubStandsConnected,
  type ConnectorServiceConnection,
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
import { useCloudProviderKeyScope } from "@/hooks/providers/use-cloud-provider-api-key-query";
import {
  configurationMcpServersKey,
  useConfigurationMcpServerMutations,
  useConfigurationMcpServerSave,
  useConfigurationMcpServersQuery,
  useConnectorSecrets,
  useConnectorAction,
  type EnvironmentMcpServer,
  type GuardedConnectorFence,
  type McpServerSave,
  useFencedMcpServerRemove,
} from "@/hooks/environment/team/use-mcp-servers";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import {
  isHostTransportFailure,
  toastFromHostError,
} from "@/lib/host-error-toast";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { useOpenLink } from "@/lib/links/open-link";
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
  type ConfigurationSource,
} from "./configuration-source";
import { ConfigurationWriteFeedback } from "./configuration-write-feedback";
import {
  configurationWriteIssue,
  typedWriteIssue,
  type ConfigurationWriteIssue,
} from "./configuration-write-issue";
import { connectorCredential } from "./mcp-server-form";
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
import { dropSecondPress } from "./drop-second-press";
import { useConnectorSwitch } from "./use-connector-switch";
import {
  DISABLED_SERVER_PHRASE,
  REMOVE_SERVER_LABEL,
  disconnectReach,
  disconnectTitle,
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

import { CONNECT_FAILED, connectRefusalLine } from "./connector-refusal";
const DISCONNECT_FAILED = "Couldn't disconnect. Try again.";
/** An endpoint edit leaves the server's sign-in as it is. */
const UNCHANGED_CREDENTIAL = { kind: "unchanged" } as const;

interface ConnectorVisit {
  readonly catalogueId: string;
  readonly environmentId: string;
  readonly reconnect?: ConnectorReconnect;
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
  // An owner lifts a suspension on GitHub, so the row changes behind this page.
  // A Connect view doesn't reread: its Connect is out of reach during a read.
  const suspended = services.data?.connectors
    .flatMap((row) => ("github" in row ? row.github.accounts : []))
    .some((account) => githubAccountStart(account)?.kind === "open");
  useRereadOnReturn(
    props.visit === undefined && suspended === true,
    services.refetch,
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
          usage={null}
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

function McpPage(props: { readonly children: ReactNode }): ReactNode {
  const reachLine = useEnvironmentReachLine({
    localHostName: null,
    usedOnHostName: null,
  });
  return (
    <SettingsPanelShell
      title="Connectors"
      description={reachLine ?? undefined}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      {props.children}
    </SettingsPanelShell>
  );
}

interface SavedConnectRefusal {
  readonly line: string;
  readonly origin: EnvironmentCloud;
}

interface GateFailure {
  readonly origin: EnvironmentCloud;
  readonly environmentId: string;
  readonly catalogueId: string | null;
  readonly serverId: string | null;
  readonly failed: ReturnView;
}

const NO_GATE_TARGET = {
  environmentId: null,
  catalogueId: null,
  serverId: null,
};

/** Whether the list is being read at this draw. A read that begins draws nothing. */
function useServerListReading(): boolean {
  const queries = useQueryClient();
  const { environmentId, viewerId } = useCloudProviderKeyScope();
  const key = configurationMcpServersKey(environmentId, viewerId);
  return queries.getQueryState(key)?.fetchStatus !== "idle";
}

function connectorGateRead(input: {
  readonly services: ConnectorServicesResult;
  readonly serverList: Pick<UseQueryResult, "isSuccess" | "dataUpdatedAt">;
  readonly serverListReading: boolean;
  readonly environmentId: string | null;
  readonly gateFailure: GateFailure | null;
  readonly failedRow: ReturnView | null;
  readonly connectRefusal: SavedConnectRefusal | null;
}) {
  const {
    services,
    serverList,
    serverListReading,
    environmentId,
    gateFailure,
    failedRow,
    connectRefusal,
  } = input;
  // Cached success during a refresh can still turn into a read error on either query.
  // The time of the list's answer makes the page draw on each one.
  const rowsSettled =
    services.isSuccess &&
    services.fetchStatus === "idle" &&
    serverList.isSuccess &&
    serverList.dataUpdatedAt > 0 &&
    !serverListReading;
  return {
    settledSequence: rowsSettled ? services.answer?.sequence : undefined,
    refusal:
      gateFailure &&
      gateFailure.environmentId === environmentId &&
      failedRow === gateFailure.failed &&
      failedRow.line
        ? { line: failedRow.line, origin: gateFailure.origin }
        : connectRefusal,
  };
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

function transientServerRead(error: HostRpcError): boolean {
  if (
    error.code === "UNAUTHORIZED" ||
    error.code === "E_ROLE_FORBIDDEN" ||
    error.code === "E_ENVIRONMENT_NOT_A_MEMBER"
  )
    return false;
  return error.code === "RPC_ERROR" || isHostTransportFailure(error);
}

function SettingsReturnCancellations({
  environmentId,
  isViewAllowed,
}: {
  readonly environmentId: string;
  readonly isViewAllowed: () => boolean;
}) {
  const mayEdit = useCanEditConfigurationNow();
  const views = useSyncExternalStore(subscribeReturns, () =>
    settingsCancellations(environmentId),
  );
  return (
    <>
      {views.map((view) => (
        <ConnectorReturnCancel
          key={view.phase}
          view={view}
          label={views.length === 1 ? "Cancel" : `Cancel ${view.name}`}
          isViewAllowed={() => mayEdit() && isViewAllowed()}
        />
      ))}
    </>
  );
}

function connectorServicesGate(props: {
  readonly queryError: HostRpcError | null;
  readonly githubRow: ReactNode;
  readonly canEdit: boolean;
  readonly isViewAllowed: () => boolean;
  readonly name: string;
  readonly refusal: SavedConnectRefusal | null;
  readonly onRetryQuery: () => void;
  readonly environmentId: string | null;
  readonly viewAllowed: boolean;
  readonly accessRefused: boolean;
  readonly onRetryServices: () => void;
}): ReactNode {
  const refusal = connectRefusalFeedback(props.refusal);
  if (props.queryError) {
    return (
      <>
        <McpPage>
          {refusal}
          <TeamReadFailed
            message={mcpReadFailed(props.name)}
            onRetry={props.onRetryQuery}
          />
          {props.environmentId !== null &&
          props.canEdit &&
          props.viewAllowed &&
          !props.accessRefused &&
          transientServerRead(props.queryError) ? (
            <SettingsReturnCancellations
              environmentId={props.environmentId}
              isViewAllowed={props.isViewAllowed}
            />
          ) : null}
        </McpPage>
        {/* A failed tools read still leaves the authorized accounts usable. */}
        {props.viewAllowed && !props.accessRefused ? props.githubRow : null}
      </>
    );
  }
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
        <SettingsPageLoading>Loading connectors…</SettingsPageLoading>
      )}
    </McpPage>
  );
}

interface ListedConnectorModel {
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly uncertain: boolean;
  readonly owned: EnvironmentConnectorSummary | undefined;
  readonly connected: boolean;
  /** An owned service holds something to disconnect and misses a part. */
  readonly partly: boolean;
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
      partly: false,
    };
  }
  const connection = connectorServiceConnection(service);
  return {
    service,
    uncertain,
    owned: service,
    connected: connection === "connected",
    // The server list can hold a sign-in the combined read doesn't show yet.
    // A switched-off server holds one that nothing uses.
    partly:
      connection === "partly_connected" ||
      (connection === "not_connected" &&
        server.item !== null &&
        connectorSignedIn(server)),
  };
}

/** A server that has what it signs in with, whether or not it is switched on. */
function connectorSignedIn(server: ConfigurationConnectorServer): boolean {
  return (
    server.authType !== "OAUTH" || server.oauthConnected || server.ownCredential
  );
}

function connectorSwitchedOff(server: ConfigurationConnectorServer): boolean {
  return server.item === null && connectorSignedIn(server);
}

/**
 * A catalogue service with something to disconnect. Null for a connector a
 * person added by hand, and for a leftover row that holds no sign-in.
 */
function catalogueConnection(
  server: ConfigurationConnectorServer,
  model: ListedConnectorModel,
): "on" | "off" | null {
  const { service } = model;
  if (service === undefined || catalogueLabel(server) === null) return null;
  if (connectorSwitchedOff(server)) return "off";
  return connectorSignedIn(server) ||
    connectorServiceConnection(service) !== "not_connected"
    ? "on"
    : null;
}

function listedConnectorConnected(
  server: ConfigurationConnectorServer,
  model: ListedConnectorModel,
): boolean {
  const connection = catalogueConnection(server, model);
  // Off keeps its sign-in, whatever its events still need.
  if (connection === "off") return true;
  if (model.owned !== undefined) return model.connected || model.partly;
  // A row the combined read can't confirm stands by the server list alone.
  return connection === "on" || connectorConfigured(server);
}

/**
 * A pasted credential, or a server that needs none, has no sign-in to end:
 * disconnecting it removes the server.
 */
function disconnectRemovesServer(
  server: ConfigurationConnectorServer,
  service: EnvironmentConnectorSummary,
): boolean {
  return (
    (server.authType !== "OAUTH" || server.ownCredential) &&
    (service.events === null || service.events.status === "disconnected")
  );
}

function catalogueServerControls(
  server: ConfigurationConnectorServer,
  model: ListedConnectorModel,
  held: boolean,
  page: {
    readonly disconnectingId: string | null;
    readonly onDisconnect: (
      service: EnvironmentConnectorSummary,
      opener: HTMLElement,
    ) => void;
    readonly onRemoving: (catalogueId: string) => void;
  },
): CatalogueServerControls | null {
  const { service } = model;
  const connection = catalogueConnection(server, model);
  if (connection === null || service === undefined) return null;
  return {
    off: connection === "off",
    held,
    disconnecting: page.disconnectingId === service.catalogueId,
    onDisconnect: disconnectRemovesServer(server, service)
      ? null
      : (opener) => page.onDisconnect(service, opener),
    onRemoving: () => page.onRemoving(service.catalogueId),
  };
}

/**
 * The service's Disconnect on a row someone named by hand, beside its
 * Reconnect. A row under the catalogue's name has its own above.
 */
function namedServerDisconnect(
  server: ConfigurationConnectorServer,
  model: ListedConnectorModel,
  held: boolean,
  page: {
    readonly disconnectingId: string | null;
    readonly onDisconnect: (
      service: EnvironmentConnectorSummary,
      opener: HTMLElement,
    ) => void;
    readonly onRemoving: (catalogueId: string) => void;
  },
): ServiceDisconnectControl | null {
  const { owned } = model;
  if (owned === undefined || !model.partly) return null;
  return {
    held,
    disconnecting: page.disconnectingId === owned.catalogueId,
    onDisconnect: disconnectRemovesServer(server, owned)
      ? null
      : (opener) => page.onDisconnect(owned, opener),
    onRemoving: () => page.onRemoving(owned.catalogueId),
  };
}

/**
 * Focus after Disconnect. The button pressed goes away with the connection,
 * so focus it dropped moves to the service's Connect or Add once that shows.
 */
function useConnectFocusAfterDisconnect() {
  const section = useRef<HTMLElement>(null);
  const disconnected = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (disconnected.current === null) return;
    const connect = section.current?.querySelector<HTMLElement>(
      `[data-connects="${disconnected.current}"]:not(:disabled)`,
    );
    if (!connect) return;
    disconnected.current = null;
    if (document.activeElement?.contains(connect)) connect.focus();
  });
  const disconnecting = useCallback((catalogueId: string | null): void => {
    disconnected.current = catalogueId;
  }, []);
  return { section, disconnecting };
}

/** Marks a service's Connect or Add while it has nothing to disconnect. */
function connectsMark(
  catalogueId: string,
  service: EnvironmentConnectorSummary | undefined,
): string | undefined {
  return service !== undefined &&
    connectorServiceConnection(service) !== "not_connected"
    ? undefined
    : catalogueId;
}

/** A connected catalogue service still offers Connect for its missing part. */
function offersConnect(
  model: ListedConnectorModel,
  catalogue: CatalogueServerControls | null,
): boolean {
  if (catalogue === null) return true;
  return !catalogue.off && model.owned !== undefined && !model.connected;
}

/** The catalogue service whose own disconnect is running. */
function disconnectingCatalogueId(
  action: {
    readonly isPending: boolean;
    readonly variables:
      | { readonly kind: string; readonly fence: GuardedConnectorFence | null }
      | undefined;
  },
  direct: {
    readonly isPending: boolean;
    readonly variables: { readonly catalogueId: string } | undefined;
  },
): string | null {
  if (direct.isPending) return direct.variables?.catalogueId ?? null;
  if (!action.isPending || action.variables?.kind !== "disconnect") return null;
  return action.variables.fence?.stamp.catalogueId ?? null;
}

function connectorActionState(
  actionPending: boolean,
  directPending: boolean,
  findingCreatedServer: boolean,
) {
  const toolsPending = actionPending || findingCreatedServer;
  return { toolsPending, held: toolsPending || directPending };
}

function ListedConnectorStatus(props: {
  readonly uncertain: boolean;
  readonly connected: boolean;
  readonly catalogue: CatalogueServerControls | null;
}): ReactNode {
  const { catalogue } = props;
  if (props.uncertain || !props.connected || catalogue?.off) return null;
  return (
    <span role="status" className={catalogue === null ? undefined : "sr-only"}>
      Connected
    </span>
  );
}

/** Whether a listed row has an action of its own: a sign-in or a bots' connection to start or end. */
function listedActionOffered(
  server: ConfigurationConnectorServer,
  service: EnvironmentConnectorSummary | undefined,
  canEdit: boolean,
  pool: boolean,
): boolean {
  return (
    !isGithubMcpUrl(server.url) &&
    (server.authType === "OAUTH" || hasEvents(service)) &&
    canEdit &&
    pool
  );
}

function ListedConnectorButtons(props: {
  readonly server: ConfigurationConnectorServer;
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly owned: EnvironmentConnectorSummary | undefined;
  readonly connected: boolean;
  readonly partly: boolean;
  readonly offered: boolean;
  readonly held: boolean;
  readonly onPress: (opener: HTMLElement) => void;
}): ReactNode {
  if (!props.offered) return null;
  return (
    <div className="flex items-center justify-end gap-2">
      <Button
        type="button"
        size="sm"
        disabled={
          props.held || serviceActionUnavailable(props.service, props.server)
        }
        onClick={(event) => props.onPress(event.currentTarget)}
      >
        {serviceActionLabel(
          props.owned,
          props.server,
          props.connected,
          props.partly,
        )}
      </Button>
    </div>
  );
}

function listedConnectorPresentation(
  model: ListedConnectorModel,
  attempt: ReturnView | null,
  canEdit: boolean,
  actionsHeld: boolean,
) {
  const connection =
    attempt?.state.kind === "failed" && model.connected ? null : attempt;
  const active = connection !== null && connection.state.kind !== "failed";
  return {
    controls: canEdit ? connection : null,
    // A failed attempt took nothing from the row: its line joins the rest.
    idle: !active,
    connected: !connection && model.connected,
    canEdit: canEdit && !model.uncertain && !active,
    held: model.uncertain || actionsHeld || active,
  };
}

function ListedConnectorRow(props: {
  readonly usage: ConnectorUsageRead;
  readonly server: ConfigurationConnectorServer;
  readonly combined: RenderedConnectorRows;
  readonly model: ListedConnectorModel;
  readonly environmentId: string | null;
  readonly canEdit: boolean;
  readonly pool: boolean;
  readonly actionPending: boolean;
  readonly actionsHeld: boolean;
  readonly providers: readonly ProviderId[];
  readonly onPress: (
    server: ConfigurationConnectorServer,
    model: ListedConnectorModel,
    opener: HTMLElement,
  ) => void;
  /** The service whose disconnect is running. */
  readonly disconnectingId: string | null;
  readonly onDisconnect: (
    service: EnvironmentConnectorSummary,
    opener: HTMLElement,
  ) => void;
  readonly onRemoving: (catalogueId: string) => void;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
  readonly overrideHosts: ReadonlyMap<string, EnvironmentOverrideHost>;
  readonly difference: ConnectorDifference | undefined;
}): ReactNode {
  const { model } = props;
  const byService = useConnectorReturn(
    props.environmentId,
    model.service?.catalogueId ?? null,
    null,
  );
  const byServer = useConnectorReturn(
    props.environmentId,
    null,
    props.server.serverId,
  );
  const attempt = selectConnectorReturn(byService, byServer);
  const row = listedConnectorPresentation(
    model,
    attempt,
    props.canEdit,
    props.actionsHeld,
  );
  const service = model.service;
  const hasToolsServer = service === undefined || service.tools !== null;
  const difference = hasToolsServer ? props.difference : undefined;
  const displayName = connectorDisplayName(props.server);
  const catalogue = catalogueServerControls(
    props.server,
    model,
    row.held,
    props,
  );
  const offered = listedActionOffered(
    props.server,
    model.service,
    props.canEdit,
    props.pool,
  );
  const status = (
    <ListedConnectorStatus
      uncertain={model.uncertain}
      connected={row.connected}
      catalogue={catalogue}
    />
  );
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
  return (
    <McpServerRow
      statusBadge={catalogue === null ? status : null}
      catalogue={catalogue}
      disconnect={
        catalogue === null && offered
          ? namedServerDisconnect(props.server, model, row.held, props)
          : null
      }
      overrideHosts={props.overrideHosts}
      difference={difference}
      actions={
        <>
          {catalogue === null ? null : status}
          {row.idle ? (
            <ConnectorUsage usage={props.usage} service={model.service} />
          ) : null}
          {row.controls ? (
            <ConnectorReturnControls view={row.controls} />
          ) : null}
          {row.idle ? (
            <GitlabProjects
              service={model.service}
              environmentId={props.environmentId}
              canEdit={props.canEdit}
              held={row.held}
            />
          ) : null}
          {row.idle && offersConnect(model, catalogue) ? (
            <ListedConnectorButtons
              server={props.server}
              service={model.service}
              owned={model.owned}
              connected={model.connected}
              partly={model.partly}
              offered={offered}
              held={row.held}
              onPress={(opener) => props.onPress(props.server, model, opener)}
            />
          ) : null}
        </>
      }
      server={props.server}
      displayName={displayName}
      providers={props.providers}
      canEdit={row.canEdit}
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
  readonly failed: ReturnView | null;
}

interface ExistingTokenConnector {
  readonly server: EnvironmentMcpServer;
  readonly enableAfterSave: boolean;
  readonly failed: ReturnView | null;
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
    hasNotice: Boolean(
      visibleFallback?.failed?.line || visibleEditor?.failed?.line,
    ),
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

/** A service's disconnect waiting on its answer, as the row stood at the press. */
interface ServiceDisconnect {
  /** The tools server whose pasted credential the question also speaks of. */
  readonly server: ConfigurationConnectorServer | null;
  readonly name: string;
  /** The button pressed, where focus returns. Null: the press had none. */
  readonly opener: HTMLElement | null;
  readonly send: () => void;
}

function ConnectorWriteDialogs(props: {
  readonly disconnect: ServiceDisconnect | null;
  readonly onCloseDisconnect: () => void;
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
  const { disconnect, editingToken: editing } = props;
  const failed = editing?.failed ?? props.fallback?.failed;
  // A temporarily hidden editor hasn't taken over the row's notice yet.
  useLayoutEffect(() => {
    if (failed?.line) dismissFailedReturn(failed);
  }, [failed]);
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
          notice={props.fallback.failed?.line ?? null}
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
          notice={editing.failed?.line ?? null}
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
                        ? `Token saved. Couldn't confirm whether ${connectorDisplayName(editing.server)} is on. Refresh and check.`
                        : `Token saved. ${connectorDisplayName(editing.server)} is off. Check its token and try turning it on again.`,
                  }
                : null,
            );
          }}
          onClose={props.onCloseEditing}
        />
      ) : null}
      {disconnect !== null ? (
        <DisconnectServiceDialog
          disconnect={disconnect}
          onClose={props.onCloseDisconnect}
        />
      ) : null}
    </>
  );
}

/** The open question. Only a press asks: one that closed under the person stays closed. */
function useServiceDisconnect(answerable: boolean) {
  const [disconnect, setDisconnect] = useState<ServiceDisconnect | null>(null);
  if (disconnect !== null && !answerable) setDisconnect(null);
  return {
    disconnect,
    // The second press of a double press must neither answer the question
    // the first opened nor reach the page behind one the first closed.
    setDisconnect: (next: ServiceDisconnect | null): void => {
      dropSecondPress();
      setDisconnect(next);
    },
  };
}

/**
 * The service as its Disconnect question names it: by the name of the row the
 * press came from. `server` is the tools entry with a row of its own.
 */
function disconnectName(
  catalogueId: string,
  server: ConfigurationConnectorServer | undefined,
): string {
  if (server !== undefined && catalogueLabel(server) === null)
    return server.name;
  return (
    connectorCatalogueName(catalogueId) ??
    (server === undefined ? catalogueId : connectorDisplayName(server))
  );
}

function DisconnectServiceDialog(props: {
  readonly disconnect: ServiceDisconnect;
  readonly onClose: () => void;
}): ReactNode {
  const { disconnect } = props;
  const personal = useConfigurationIsPersonal();
  const name = useConfigurationName();
  const confirm = (): void => {
    props.onClose();
    disconnect.send();
  };
  if (disconnect.server !== null)
    return (
      <RemoveServerDialog
        server={disconnect.server}
        displayName={disconnect.name}
        disconnects
        pending={false}
        returnFocusTo={disconnect.opener}
        onOpenChange={props.onClose}
        onConfirm={confirm}
      />
    );
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={props.onClose}
      title={disconnectTitle(disconnect.name)}
      description={disconnectReach(personal, name, disconnect.name)}
      cascadeSummary={null}
      actionLabel="Disconnect"
      isPending={false}
      blockedReason={null}
      returnFocusTo={disconnect.opener}
      onConfirm={confirm}
    />
  );
}

function isOAuthCatalogueServer(
  server: ConfigurationConnectorServer,
  entry: ConnectorCatalogueEntry | undefined,
): entry is ConnectorCatalogueEntry {
  return (
    entry !== undefined &&
    entry.id !== "github" &&
    entry.id !== "square" &&
    entry.signIn !== "none" &&
    server.authType === "OAUTH" &&
    !server.ownCredential
  );
}

function foldedConnectorEntry(
  server: ConfigurationConnectorServer,
  allServers: readonly ConfigurationConnectorServer[],
  serviceRows: RenderedConnectorRows["rows"],
  environmentId: string | null,
): ConnectorCatalogueEntry | null {
  const entry = catalogueEntry(server.url);
  if (
    environmentId === null ||
    server.oauthConnected ||
    !isOAuthCatalogueServer(server, entry)
  ) {
    return null;
  }
  const service = serviceRows.find((row) => row.catalogueId === entry.id);
  if (service === undefined || service.tools?.status === "connected") {
    return null;
  }
  // Beside a connected bot only an entry without an item folds: a computer's
  // own settings hang on an item.
  if (service.events?.status === "connected" && server.item !== null) {
    return null;
  }
  const namedServerId = service.tools === null ? null : service.tools.serverId;
  if (namedServerId !== null) {
    return namedServerId === server.serverId ? entry : null;
  }
  const sameKind = allServers.filter(
    (candidate) =>
      sameConnectorUrl(candidate.url, entry.url) &&
      isOAuthCatalogueServer(candidate, entry),
  );
  return sameKind.length === 1 ? entry : null;
}

function dismissFailedEntryAttempt(
  environmentId: string,
  service: RenderedConnectorRows["rows"][number],
  folded: ReadonlyMap<string, ConfigurationConnectorServer>,
): void {
  const entryId =
    service.tools?.serverId ?? folded.get(service.catalogueId)?.serverId;
  if (entryId === undefined) return;
  const attempt = returnView(connectorKey(environmentId, null, entryId));
  if (attempt !== null) dismissFailedReturn(attempt);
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
  const folded = new Map<string, ConfigurationConnectorServer>();
  const unfolded: ConfigurationConnectorServer[] = [];
  for (const server of allServers) {
    const entry = foldedConnectorEntry(
      server,
      allServers,
      serviceRows,
      environmentId,
    );
    if (entry !== null) folded.set(entry.id, server);
    else unfolded.push(server);
  }
  const servers = unfolded.filter(
    (server) =>
      matches(server.name) ||
      matches(
        connectorShownAccount(
          serviceRows.find((row) => row.tools?.serverId === server.serverId),
        ) ?? "",
      ) ||
      matches(connectorDisplayName(server)) ||
      (server.url !== null && matches(server.url)),
  );
  const available = CONNECTOR_CATALOGUE.filter((entry) => {
    const service = serviceRows.find((row) => row.catalogueId === entry.id);
    if (entry.id === "github") return false;
    if (environmentId !== null) {
      return (
        service !== undefined &&
        !unfolded.some((server) => server.serverId === service.tools?.serverId)
      );
    }
    return !unfolded.some((server) => sameConnectorUrl(server.url, entry.url));
  }).filter((entry) => {
    const foldedServer = folded.get(entry.id);
    return (
      matches(entry.name) ||
      matches(entry.category) ||
      matches(
        connectorShownAccount(
          serviceRows.find((row) => row.catalogueId === entry.id),
        ) ?? "",
      ) ||
      (foldedServer !== undefined &&
        (matches(foldedServer.name) ||
          (foldedServer.url !== null && matches(foldedServer.url))))
    );
  });
  return { servers, available, folded, matches };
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
  services: ConnectorServicesResult,
): boolean {
  return (
    environmentId !== null &&
    (!viewAllowed || services.isPending || services.accessRefused)
  );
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
  return {
    genericServers,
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

/**
 * The team whose seat read answered viewer, else null. A row whose seat read
 * failed also lists as viewer, but with no provider handle, and a failed
 * re-read has no role, so neither counts. It only ends an offer and grants
 * nothing.
 */
function confirmedTeamViewerOf(source: ConfigurationSource): string | null {
  return source.kind === "pool" &&
    source.configuration === "team" &&
    source.effectiveRole === "viewer" &&
    source.providerHandle !== null
    ? source.environmentId
    : null;
}

function EnvironmentMcpServers({
  services,
  visit,
}: {
  readonly visit: ConnectorVisit | undefined;
  readonly services: ConnectorServicesResult;
}): ReactNode {
  const viewAlive = useRef<boolean>(true);
  useLayoutEffect(() => {
    viewAlive.current = true;
    return () => {
      viewAlive.current = false;
    };
  }, []);
  const serviceViewAllowed = services.isViewAllowed;
  const refetchConnectorServices = services.refetch;
  const openedAddToTeam = useRereadAfterAddToTeam(services);
  const query = useConfigurationMcpServersQuery(false);
  const serverListReading = useServerListReading();
  const providers = useMcpProviders();
  const canEdit = useCanEditConfiguration();
  const name = useConfigurationName();
  const source = useConfigurationSource();
  const cloudSource = useEnvironmentCloud();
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
  const { section, disconnecting } = useConnectFocusAfterDisconnect();
  const disconnectSlot = useWriteSlot<"disconnect">();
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
  const direct = useDirectConnectorDisconnect();
  const openLink = useOpenLink();
  const [findingCreatedServer, setFindingCreatedServer] = useState(false);
  const { toolsPending, held: actionsHeld } = connectorActionState(
    action.isPending,
    direct.isPending,
    findingCreatedServer,
  );
  const disconnectingId = disconnectingCatalogueId(action, direct);
  const environmentId = source.kind === "pool" ? source.environmentId : null;
  const confirmedViewerOf = confirmedTeamViewerOf(source);
  // On a confirmed viewer's page, a GitHub install's relink offer ends for
  // good, including on an attempt restored or answered meanwhile and before
  // the connector rows load, so regaining the role later shows none. Any
  // other seat that can't edit, Personal included, only hides it.
  useEffect(() => {
    if (confirmedViewerOf === null) return;
    const withdraw = () => withdrawGithubRelink(confirmedViewerOf);
    withdraw();
    return subscribeReturns(withdraw);
  }, [confirmedViewerOf]);
  const latestPress = useRef(0);
  const [gateFailure, setGateFailure] = useState<GateFailure | null>(null);
  const gateTarget = gateFailure ?? NO_GATE_TARGET;
  const failedRow = useConnectorReturn(
    gateTarget.environmentId,
    gateTarget.catalogueId,
    gateTarget.serverId,
  );
  const { settledSequence, refusal } = connectorGateRead({
    services,
    serverList: query,
    serverListReading,
    environmentId,
    gateFailure,
    failedRow,
    connectRefusal,
  });
  const [seenRead, setSeenRead] = useState(settledSequence);
  // A later failed read must never revive a refusal cleared by a successful one.
  if (settledSequence !== undefined && settledSequence !== seenRead) {
    setSeenRead(settledSequence);
    if (gateFailure !== null) setGateFailure(null);
  }
  const startPress = () => {
    setGateFailure(null);
    setConnectRefusal(null);
    setFindingCreatedServer(false);
    setEditingToken(null);
    setFallback(null);
    return ++latestPress.current;
  };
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
  const { genericServers, githubServers } = githubServerRows(rows, query);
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
  const { disconnect, setDisconnect } = useServiceDisconnect(
    canEdit &&
      query.isSuccess &&
      !isServiceGateClosed(environmentId, viewAllowed, services),
  );
  if (
    query.isPending ||
    query.isError ||
    isServiceGateClosed(environmentId, viewAllowed, services)
  ) {
    return connectorServicesGate({
      githubRow:
        visit === undefined && github.row !== undefined ? githubRow : null,
      queryError: query.error,
      canEdit,
      isViewAllowed: serviceViewAllowed,
      name,
      refusal,
      onRetryQuery: () => void query.refetch(),
      environmentId,
      viewAllowed,
      accessRefused: services.accessRefused,
      onRetryServices: () => void refetchConnectorServices(),
    });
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
  const { servers, available, folded, matches } = filterEnvironmentConnectors(
    genericServers,
    combined.rows,
    environmentId,
    search,
  );
  const showGithub = matchesGithub(github, githubServers, matches);
  const editCreatedToken = (
    serverId: string,
    origin: EnvironmentCloud,
    pressId: number,
    failed: ReturnView,
  ): void => {
    // The editor still belongs to this press until the newly created row is read.
    const current = () =>
      latestPress.current === pressId &&
      pageCurrent() &&
      origin.onOriginSignIn() &&
      returnView(failed.key) === failed;
    setFindingCreatedServer(true);
    void query
      .refetch()
      .then((result) => {
        if (!current()) return;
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
          failed,
        });
      })
      .catch(() => {
        if (!current()) return;
        setIssue({
          kind: "refused",
          line: "Couldn't read this connector. Try again.",
        });
      })
      .finally(() => {
        if (latestPress.current === pressId) setFindingCreatedServer(false);
      });
  };
  const run = (next: Parameters<typeof action.mutate>[0]): void => {
    setIssue(null);
    startPress();
    action.mutate(next, { onSuccess: () => void refetchConnectorServices() });
  };
  const begin = (
    target: Exclude<ConnectorPress["target"], { kind: "github" }>,
    label: string,
    entry: ConnectorCatalogueEntry | undefined,
  ): void => {
    if (environmentId === null || !pageCurrent()) return;
    const pressId = startPress();
    const origin = renderedRead?.cloud ?? cloudSource?.() ?? null;
    if (!origin || (target.kind === "service" && !renderedRead)) {
      setIssue({ kind: "refused", line: CONNECT_FAILED });
      return;
    }
    if (target.kind === "service")
      dismissFailedEntryAttempt(environmentId, target.row, folded);
    setIssue(null);
    void connectFromSettings({
      environmentId,
      cloud: origin,
      read: target.kind === "service" ? renderedRead : null,
      target,
      name: label,
      current: () =>
        pageCurrent() &&
        (target.kind === "custom" || renderedRead?.accessCurrent() === true),
      lifetime: pageCurrent,
      refused: (code, createdId, failed) => {
        if (
          latestPress.current !== pressId ||
          !pageCurrent() ||
          !origin.onOriginSignIn()
        )
          return;
        if (!failed) {
          rememberConnectRefusal(connectRefusalLine(code), origin);
          return;
        }
        if (returnView(failed.key) !== failed) return;
        setGateFailure({
          environmentId,
          origin,
          catalogueId:
            target.kind === "service" ? target.row.catalogueId : null,
          serverId: target.kind === "custom" ? target.serverId : null,
          failed,
        });
        if (
          code !== "oauth_client_unconfigured" &&
          code !== "connector_credential_conflict"
        )
          return;
        const existing =
          target.kind === "service"
            ? target.row.tools?.serverId
            : target.serverId;
        const server = query.data.find((item) => item.serverId === existing);
        if (server) {
          setEditingToken({
            server,
            enableAfterSave: code === "oauth_client_unconfigured",
            failed,
          });
        } else if (createdId) {
          editCreatedToken(createdId, origin, pressId, failed);
        } else if (entry) {
          setFallback({
            entry,
            name: availableConnectorName(
              entry.id,
              query.data.map((item) => item.name),
            ),
            failed,
          });
        }
      },
    });
  };
  /**
   * Every connected part of a service: the atomic action, or the guarded
   * tools row. Either asks first, and sends the row as it stood at the press.
   */
  const disconnectService = (
    service: EnvironmentConnectorSummary,
    environmentId: string,
    opener: HTMLElement | null,
  ): void => {
    const catalogueId = ownedCatalogueId(service.catalogueId);
    // The press came from the server's own row only where the read names it
    // as the service's tools and it isn't folded into the service's row.
    const withOwnRow = (
      entry: ConfigurationConnectorServer | undefined,
    ): ConfigurationConnectorServer | undefined =>
      entry !== undefined &&
      service.tools?.serverId === entry.serverId &&
      folded.get(service.catalogueId)?.serverId !== entry.serverId
        ? entry
        : undefined;
    const managedWithoutTools =
      isManagedElsewhere(service.events) && service.tools === null;
    if (
      catalogueId !== null &&
      !managedWithoutTools &&
      service.events !== null
    ) {
      const toolsId = service.actionSnapshot.tools?.serverId;
      const server = query.data.find((item) => item.serverId === toolsId);
      if (toolsId !== undefined && server === undefined) {
        startPress();
        // Its credential is unknown, so what the question says is too.
        setIssue({ kind: "refused", line: DISCONNECT_FAILED });
        // Either read may be the older one.
        void query.refetch();
        void refetchConnectorServices();
        return;
      }
      const send = (): void => {
        const release = disconnectSlot.take("disconnect");
        if (release === null) return;
        startPress();
        disconnecting(catalogueId);
        void direct
          .mutateAsync({
            environmentId,
            catalogueId,
            actionSnapshot: service.actionSnapshot,
            read: renderedRead,
            viewCurrent: pageCurrent,
          })
          .then((uninstallUrl) => {
            setIssue(null);
            // Sentry keeps our app until the person uninstalls it there.
            if (uninstallUrl !== null && pageCurrent())
              void openLink(uninstallUrl, "account", null);
          })
          .catch(() => {
            disconnecting(null);
            setIssue({ kind: "refused", line: DISCONNECT_FAILED });
          })
          .finally(release);
      };
      // No sign-in brings back a token someone pasted.
      const pasted =
        server !== undefined &&
        (server.authType !== "OAUTH" || server.ownCredential);
      setDisconnect({
        server: pasted ? server : null,
        name: disconnectName(catalogueId, withOwnRow(server)),
        opener,
        send,
      });
      return;
    }
    const toolsServerId = service.tools?.serverId ?? null;
    if (toolsServerId === null) return;
    const tools = query.data.find((item) => item.serverId === toolsServerId);
    setDisconnect({
      server: null,
      name: disconnectName(service.catalogueId, withOwnRow(tools)),
      opener,
      send: () => {
        const release = disconnectSlot.take("disconnect");
        if (release === null) return;
        setIssue(null);
        startPress();
        disconnecting(service.catalogueId);
        void action
          .mutateAsync({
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
          })
          .then(() => {
            if (pageCurrent()) void refetchConnectorServices();
          })
          .catch(() => disconnecting(null))
          .finally(release);
      },
    });
  };
  const runService = (
    service: EnvironmentConnectorSummary,
    entry: ConnectorCatalogueEntry | undefined,
    opener: HTMLElement | null,
  ): void => {
    if (environmentId === null || service.catalogueId === "github") return;
    const step = unifiedConnectStep(service);
    if (step.kind === "done") {
      disconnectService(service, environmentId, opener);
      return;
    }
    if (step.kind === "unavailable") return;
    if (step.kind === "tools" && entry?.signIn === "none") {
      run({
        kind: "create",
        environmentId,
        entry,
        name: availableConnectorName(
          entry.id,
          query.data.map((item) => item.name),
        ),
        fence: {
          stamp: {
            catalogueId: entry.id,
            actionSnapshot: service.actionSnapshot,
          },
          read: renderedRead,
        },
        current: pageCurrent,
      });
      return;
    }
    begin(
      { kind: "service", row: service },
      connectorCatalogueName(service.catalogueId) ??
        entry?.name ??
        service.catalogueId,
      entry,
    );
  };
  const reconnectService = (
    service: EnvironmentConnectorSummary,
    entry: ConnectorCatalogueEntry | undefined,
  ): void => {
    if (environmentId === null || service.catalogueId === "github") return;
    if (reconnectConnectStep(service).kind !== "start") return;
    begin(
      { kind: "service", row: service, reconnect: true },
      connectorCatalogueName(service.catalogueId) ??
        entry?.name ??
        service.catalogueId,
      entry,
    );
  };
  const pressListedConnector = (
    server: ConfigurationConnectorServer,
    model: ListedConnectorModel,
    opener: HTMLElement | null,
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
        startPress();
        setEditingToken({ server, enableAfterSave: true, failed: null });
        return;
      }
      runService(service, entry, opener);
      return;
    }
    if (source.kind !== "pool") return;
    if (!model.connected && catalogueEntry(server.url)?.id === "square") {
      startPress();
      setEditingToken({
        server,
        enableAfterSave: true,
        failed: null,
      });
      return;
    }
    if (model.connected) {
      const { environmentId } = source;
      setDisconnect({
        server: null,
        name: connectorDisplayName(server),
        opener,
        send: () => {
          const release = disconnectSlot.take("disconnect");
          if (release === null) return;
          setIssue(null);
          startPress();
          void action
            .mutateAsync({
              kind: "disconnect",
              environmentId,
              serverId: server.serverId,
              fence: null,
            })
            .then(() => {
              if (pageCurrent()) void refetchConnectorServices();
            })
            .catch(() => undefined)
            .finally(release);
        },
      });
      return;
    }
    if (server.updatedAt === undefined) {
      startPress();
      setIssue({
        kind: "refused",
        line: connectRefusalLine("connector_return_unavailable"),
      });
      return;
    }
    begin(
      {
        kind: "custom",
        serverId: server.serverId,
        updatedAt: new Date(server.updatedAt).toISOString(),
      },
      connectorDisplayName(server),
      undefined,
    );
  };
  const writeDialogs = (
    <ConnectorWriteDialogs
      disconnect={disconnect}
      onCloseDisconnect={() => setDisconnect(null)}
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
          onRetry={() => {
            void query.refetch();
            void refetchConnectorServices();
          }}
          pageCurrent={pageCurrent}
          runService={runService}
          reconnectService={reconnectService}
          pressListedConnector={pressListedConnector}
        />
        {writeDialogs}
      </McpPage>
    );
  }
  return (
    <McpPage>
      <section
        ref={section}
        className="flex flex-col gap-3"
        aria-label="Connectors"
      >
        {connectFeedback}
        <ConfigurationWriteFeedback issue={issue} />
        {servicesNotice}
        <ConnectedServersHeading
          canEdit={canEdit}
          onAdd={() => {
            startPress();
            setAdding(true);
          }}
        />
        <EmptyConnectorHostLine
          empty={query.data.length === folded.size}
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
                connected: listedConnectorConnected(server, model),
                content: (
                  <ListedConnectorRow
                    usage={usage}
                    server={server}
                    combined={combined}
                    model={model}
                    environmentId={environmentId}
                    canEdit={canEdit}
                    pool={source.kind === "pool"}
                    actionPending={toolsPending}
                    actionsHeld={actionsHeld}
                    providers={providers}
                    onPress={pressListedConnector}
                    onDisconnect={(service, opener) => {
                      if (environmentId !== null)
                        disconnectService(service, environmentId, opener);
                    }}
                    disconnectingId={disconnectingId}
                    onRemoving={disconnecting}
                    onIssue={(next) => {
                      // A removal that failed leaves no Connect to move to.
                      if (next !== null) disconnecting(null);
                      setIssue(next);
                    }}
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
              const foldedServer = folded.get(entry.id);
              const service = combined.rows.find(
                (row) => row.catalogueId === entry.id,
              );
              const ownedService =
                service !== undefined &&
                ownedCatalogueId(service.catalogueId) !== null
                  ? service
                  : undefined;
              const connection =
                ownedService === undefined
                  ? "not_connected"
                  : connectorServiceConnection(ownedService);
              const connected = connection === "connected";
              return {
                key: entry.id,
                connected: connection !== "not_connected",
                content: (
                  <ConnectorCatalogueRow
                    environmentId={environmentId}
                    name={entry.name}
                    catalogueId={entry.id}
                    serverId={foldedServer?.serverId ?? null}
                    canEdit={canEdit}
                    connected={connected}
                    subtitle={
                      !canEdit && connection === "not_connected"
                        ? "Not connected"
                        : null
                    }
                    service={service}
                    usage={usage}
                    actions={
                      <>
                        <GitlabProjects
                          service={service}
                          environmentId={environmentId}
                          canEdit={canEdit}
                          held={actionsHeld}
                        />
                        {canEdit && source.kind === "pool" ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              data-connects={connectsMark(
                                entry.id,
                                ownedService,
                              )}
                              variant={connected ? "outline" : "default"}
                              disabled={
                                actionsHeld ||
                                serviceActionUnavailable(
                                  ownedService,
                                  foldedServer,
                                ) ||
                                query.data.some(
                                  (server) =>
                                    catalogueEntry(server.url)?.id ===
                                      entry.id &&
                                    toolsReadsDisagree({
                                      url: server.url,
                                      combined: combined.rows,
                                      listed: query.data,
                                    }),
                                )
                              }
                              onClick={(event) => {
                                const name = availableConnectorName(
                                  entry.id,
                                  query.data.map((server) => server.name),
                                );
                                if (entry.id === "square") {
                                  startPress();
                                  setFallback({ entry, name, failed: null });
                                  return;
                                }
                                if (service !== undefined) {
                                  runService(
                                    service,
                                    entry,
                                    event.currentTarget,
                                  );
                                  return;
                                }
                              }}
                            >
                              <ServiceActionLabel
                                connection={connection}
                                disconnecting={disconnectingId === entry.id}
                                connectLabel={connectLabel(entry)}
                              />
                            </Button>
                            <DisconnectBesideConnect
                              service={ownedService}
                              pending={disconnectingId === entry.id}
                              disabled={actionsHeld}
                              onPress={disconnectService}
                              environmentId={environmentId}
                            />
                          </>
                        ) : null}
                      </>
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
                  matches(connectorShownAccount(service) ?? "")
                )
              )
                return [];
              const connection = connectorServiceConnection(service);
              return [
                {
                  key: entry.id,
                  connected: connection !== "not_connected",
                  content: (
                    <ConnectorCatalogueRow
                      environmentId={environmentId}
                      name={entry.name}
                      catalogueId={entry.id}
                      serverId={null}
                      canEdit={canEdit}
                      connected={connection === "connected"}
                      subtitle={
                        !canEdit && connection === "not_connected"
                          ? "Not connected"
                          : null
                      }
                      service={service}
                      usage={usage}
                      actions={
                        canEdit && source.kind === "pool" ? (
                          <ServiceOnlyActions
                            service={service}
                            environmentId={environmentId}
                            disconnecting={disconnectingId === entry.id}
                            held={actionsHeld}
                            onRun={(opener) =>
                              runService(service, undefined, opener)
                            }
                            onAddToTeam={openedAddToTeam}
                            onDisconnect={disconnectService}
                          />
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

function ServiceOnlyActions(props: {
  readonly service: EnvironmentConnectorSummary;
  readonly environmentId: string;
  readonly disconnecting: boolean;
  readonly held: boolean;
  readonly onRun: (opener: HTMLElement) => void;
  readonly onAddToTeam: () => void;
  readonly onDisconnect: (
    service: EnvironmentConnectorSummary,
    environmentId: string,
    opener: HTMLElement,
  ) => void;
}): ReactNode {
  const { service, disconnecting, held } = props;
  const connection = connectorServiceConnection(service);
  const connected = connection === "connected";
  const addUrl = "teamsAddUrl" in service ? service.teamsAddUrl : undefined;
  return (
    <>
      {addUrl === undefined ? null : (
        <AddToTeamButton
          url={addUrl}
          disabled={held}
          size="sm"
          variant={connected ? "outline" : "default"}
          className={undefined}
          onOpen={props.onAddToTeam}
        />
      )}
      {/*
        A waiting Teams keeps Reconnect beside its link. A lapsed Microsoft
        sign-in reads the same as no team yet, and adding a team doesn't
        repair it.
      */}
      <Button
        type="button"
        size="sm"
        data-connects={connectsMark(service.catalogueId, service)}
        variant={connected || addUrl !== undefined ? "outline" : "default"}
        disabled={held || unifiedConnectStep(service).kind === "unavailable"}
        onClick={(event) => props.onRun(event.currentTarget)}
      >
        <ServiceActionLabel
          connection={connection}
          disconnecting={disconnecting}
          connectLabel="Connect"
        />
      </Button>
      <DisconnectBesideConnect
        service={service}
        pending={disconnecting}
        disabled={held}
        onPress={props.onDisconnect}
        environmentId={props.environmentId}
      />
    </>
  );
}

/** A partly connected service's Disconnect, beside its Reconnect or its link. */
function DisconnectBesideConnect(props: {
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly environmentId: string | null;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly onPress: (
    service: EnvironmentConnectorSummary,
    environmentId: string,
    opener: HTMLElement,
  ) => void;
}): ReactNode {
  const { service, environmentId } = props;
  if (
    service === undefined ||
    environmentId === null ||
    connectorServiceConnection(service) !== "partly_connected"
  )
    return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={props.disabled}
      onClick={(event) =>
        props.onPress(service, environmentId, event.currentTarget)
      }
    >
      {props.pending ? <MutedAgentSpinner /> : null}
      Disconnect
    </Button>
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
  const servicesNotice = (
    <TeamReadFailed
      message={mcpReadFailed(name)}
      onRetry={() => void services.refetch()}
    />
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
  partly: boolean,
): string {
  if (service === undefined) return connectorActionLabel(server);
  if (connected) return "Disconnect";
  return partly ? "Reconnect" : "Connect";
}

function connectLabel(entry: ConnectorCatalogueEntry): string {
  return entry.signIn === "none" || entry.id === "square" ? "Add" : "Connect";
}

function ServiceActionLabel(props: {
  readonly connection: ConnectorServiceConnection;
  readonly disconnecting: boolean;
  readonly connectLabel: string;
}): ReactNode {
  if (props.connection === "partly_connected") return "Reconnect";
  if (props.connection === "not_connected") return props.connectLabel;
  return (
    <>
      {props.disconnecting ? <MutedAgentSpinner /> : null}
      Disconnect
    </>
  );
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

/** A catalogue service's own controls, in place of the switch and Remove. */
interface ServiceDisconnectControl {
  readonly held: boolean;
  /** Its own service disconnect is running. */
  readonly disconnecting: boolean;
  /** Null where disconnecting removes the server, which asks its own question. */
  readonly onDisconnect: ((opener: HTMLElement) => void) | null;
  /** The confirmed removal is on its way. */
  readonly onRemoving: () => void;
}

interface CatalogueServerControls extends ServiceDisconnectControl {
  readonly off: boolean;
}

/** The Disconnect that a row's removal is, where it is one. */
function removalDisconnect(
  catalogue: CatalogueServerControls | null,
  named: ServiceDisconnectControl | null,
): ServiceDisconnectControl | null {
  return catalogue ?? (named?.onDisconnect === null ? named : null);
}

function McpServerRow(props: {
  readonly statusBadge: ReactNode;
  readonly catalogue: CatalogueServerControls | null;
  /** A hand-named server's service Disconnect, beside its Reconnect. */
  readonly disconnect: ServiceDisconnectControl | null;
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
  const { server, catalogue, displayName, onIssue } = props;
  const legacyGithub = isGithubMcpUrl(server.url);
  const catalogueId =
    props.fence?.stamp.catalogueId ?? catalogueEntry(server.url)?.id ?? null;
  const source = useConfigurationSource();
  const { remove } = useConfigurationMcpServerMutations();
  const fencedRemove = useFencedMcpServerRemove();
  const configuration = useConfigurationName();
  const connector = useConnectorSwitch(server);
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const removal = useWriteSlot<"remove">();
  const using = providersUsing(server, props.providers);
  const enabled = connector.on;
  const removing = [remove, fencedRemove].some((write) => write.isPending);
  const removeOpen = props.canEdit && confirming;
  const ending = removalDisconnect(catalogue, props.disconnect);
  const collapsed =
    catalogue === null
      ? collapsedServerStatus(server, enabled, using, props.providers.length)
      : catalogueServerStatus(catalogue, props.canEdit);
  const status = shownServerStatus({ open, enabled, detail, collapsed });
  return (
    <div className="rounded-lg border border-border/60">
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 p-3">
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
              {status === null ? null : (
                <ServerStatus enabled={enabled} line={status} />
              )}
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
            }}
            hostFilterLabel={props.displayName}
            className={undefined}
          />
        ) : null}
        {props.actions}
        {props.canEdit ? (
          <ServerControls
            displayName={props.displayName}
            catalogue={catalogue}
            disconnect={props.disconnect}
            enabled={enabled}
            switching={connector.saving}
            removing={removing}
            canToggle={props.canToggle}
            onEnabled={(next) =>
              connector.press({
                enabled: next,
                fence: props.fence,
                // A switch answers a configuration write, not an item write: it
                // has no conflict to show.
                onResult: (result) =>
                  onIssue(
                    switchIssue(result, configuration, displayName, next),
                  ),
                onFailed: (error) =>
                  toastFromHostError(
                    error,
                    serverSwitchFailed(displayName, next),
                  ),
              })
            }
            onRemove={() => setConfirming(true)}
          />
        ) : null}
      </div>
      {removeOpen ? (
        <RemoveServerDialog
          server={server}
          displayName={props.displayName}
          disconnects={ending !== null}
          pending={removing}
          returnFocusTo={null}
          onOpenChange={setConfirming}
          onConfirm={() => {
            if (source.kind !== "pool" || !props.canEdit) return;
            const release = removal.take("remove");
            if (release === null) return;
            ending?.onRemoving();
            const failedLine =
              ending === null
                ? "Couldn't remove this server."
                : DISCONNECT_FAILED;
            const settled = {
              onSuccess: (result: EnvironmentConfigurationWriteResponse) =>
                props.onIssue(typedWriteIssue(result, failedLine)),
              onSettled: () => {
                release();
                setConfirming(false);
              },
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
              {
                ...settled,
                onError: () =>
                  props.onIssue({ kind: "refused", line: failedLine }),
              },
            );
          }}
        />
      ) : null}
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

interface ServerControlsProps {
  readonly displayName: string;
  readonly catalogue: CatalogueServerControls | null;
  readonly disconnect: ServiceDisconnectControl | null;
  readonly enabled: boolean;
  readonly switching: boolean;
  readonly removing: boolean;
  readonly canToggle: boolean;
  readonly onEnabled: (next: boolean) => void;
  readonly onRemove: () => void;
}

/** A hand-named server: its switch and Remove, and its service's Disconnect. */
function NamedServerControls(props: ServerControlsProps): ReactNode {
  const { removing } = props;
  const service = props.disconnect;
  const pending = props.switching || removing;
  return (
    <div className="flex shrink-0 items-center gap-2">
      {service === null ? null : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending || service.held}
          onClick={(event) => {
            if (service.onDisconnect === null) props.onRemove();
            else service.onDisconnect(event.currentTarget);
          }}
        >
          {removing || service.disconnecting ? <MutedAgentSpinner /> : null}
          Disconnect
        </Button>
      )}
      <Switch
        aria-label={props.displayName}
        checked={props.enabled}
        disabled={pending || !props.canToggle}
        onCheckedChange={props.onEnabled}
      />
      {/* Where Disconnect removes the server, it is the one way to do so. */}
      {service?.onDisconnect === null ? null : (
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          disabled={pending || service?.held === true}
          aria-label={`Remove ${props.displayName}`}
          onClick={props.onRemove}
        >
          <Trash2 className="size-4" />
        </Button>
      )}
    </div>
  );
}

function ServerControls(props: ServerControlsProps): ReactNode {
  const { catalogue, switching, removing } = props;
  const busy = switching || removing || catalogue?.held === true;
  const turnedOn = useRef<HTMLButtonElement | null>(null);
  const disconnect = useRef<HTMLButtonElement>(null);
  // Turn on goes away once the service is on. Focus it dropped moves to the
  // button left beside it.
  useLayoutEffect(() => {
    if (busy || turnedOn.current === null || turnedOn.current.isConnected)
      return;
    turnedOn.current = null;
    if (document.activeElement?.contains(disconnect.current))
      disconnect.current?.focus();
  });
  if (catalogue === null) return <NamedServerControls {...props} />;
  return (
    <div className="flex shrink-0 items-center gap-2">
      {catalogue.off ? (
        <Button
          type="button"
          size="sm"
          aria-label={`Turn on ${props.displayName}`}
          disabled={busy || !props.canToggle}
          onClick={(event) => {
            turnedOn.current = event.currentTarget;
            props.onEnabled(true);
          }}
        >
          {switching ? <MutedAgentSpinner /> : null}
          Turn on
        </Button>
      ) : null}
      <Button
        ref={disconnect}
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={(event) => {
          if (catalogue.onDisconnect === null) props.onRemove();
          else catalogue.onDisconnect(event.currentTarget);
        }}
      >
        {removing || catalogue.disconnecting ? <MutedAgentSpinner /> : null}
        Disconnect
      </Button>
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
  enabled: boolean,
  using: readonly ProviderId[],
  total: number,
): string {
  if (!enabled) return [server.transport, DISABLED_SERVER_PHRASE].join(" · ");
  // Just switched on: the list says who uses it once it has that.
  if (server.item === null)
    return [serverSwitchLabel(true), server.transport].join(" · ");
  return [
    serverSwitchLabel(true),
    server.transport,
    providersPhrase(
      using.map((id) => providerDisplayName(id)),
      total,
    ),
  ].join(" · ");
}

/** An open row says its detail, unless it was just switched off. */
function shownServerStatus(row: {
  readonly open: boolean;
  readonly enabled: boolean;
  readonly detail: string | null;
  readonly collapsed: string | null;
}): string | null {
  return row.open && row.enabled && row.detail !== null
    ? row.detail
    : row.collapsed;
}

/** An editor's row says it is off by offering Turn on. */
function catalogueServerStatus(
  catalogue: CatalogueServerControls,
  canEdit: boolean,
): string | null {
  return catalogue.off && !canEdit ? serverSwitchLabel(false) : null;
}

/** Remove's confirm: where the server goes from, and what its secret does. */
function RemoveServerDialog(props: {
  readonly server: EnvironmentMcpServer;
  readonly displayName: string;
  /** Whether the press that opened it was a catalogue service's Disconnect. */
  readonly disconnects: boolean;
  readonly pending: boolean;
  /** The button pressed, where its caller knows it. */
  readonly returnFocusTo: HTMLElement | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const name = useConfigurationName();
  const { secretId } = props.server.credential;
  const preview = useConnectorSecrets(secretId !== null, secretId);
  const credential = connectorCredential(props.server, preview.data ?? []);
  const waiting = secretId !== null && !preview.isSuccess;
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={props.onOpenChange}
      title={
        props.disconnects
          ? disconnectTitle(props.displayName)
          : removeTitle(props.displayName)
      }
      description={(props.disconnects ? disconnectReach : removeReach)(
        personal,
        name,
        props.displayName,
      )}
      cascadeSummary={null}
      actionLabel={props.disconnects ? "Disconnect" : REMOVE_SERVER_LABEL}
      isPending={props.pending}
      blockedReason={waiting ? "" : null}
      returnFocusTo={props.returnFocusTo}
      onConfirm={props.onConfirm}
    >
      {waiting && preview.isError ? (
        <TeamReadFailed
          message="Couldn't check this connector's credential."
          onRetry={() => void preview.refetch()}
        />
      ) : null}
      {waiting && preview.isPending ? <MutedAgentSpinner /> : null}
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
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="max-w-full self-start"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className="truncate">
          {GITHUB_ACCOUNT_COPY.tools(managedGithub.accountLogin)}
        </span>
      </Button>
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
  readonly onRetry: () => void;
  readonly pageCurrent: () => boolean;
  readonly runService: (
    service: EnvironmentConnectorSummary,
    entry: ConnectorCatalogueEntry | undefined,
    opener: HTMLElement | null,
  ) => void;
  readonly reconnectService: (
    service: EnvironmentConnectorSummary,
    entry: ConnectorCatalogueEntry | undefined,
  ) => void;
  readonly pressListedConnector: (
    server: ConfigurationConnectorServer,
    model: ListedConnectorModel,
    opener: HTMLElement | null,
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
      onRetry={props.onRetry}
      onPress={() => {
        if (
          service === undefined ||
          !props.pageCurrent() ||
          (!visit.reconnect && unifiedConnectStep(service).kind === "done")
        )
          return;
        if (visit.reconnect) {
          props.reconnectService(service, entry);
          return;
        }
        // A visit never disconnects, so its press has no button to return to.
        if (server === undefined) props.runService(service, entry, null);
        else {
          const model = listedConnectorModel(server, rows, false, listed);
          if (model.service === service)
            props.pressListedConnector(server, model, null);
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

function connectorVisitState(input: {
  readonly connection: ReturnView | null;
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly ready: boolean;
  readonly reconnected: boolean;
  readonly pending: boolean;
  readonly disabled: boolean;
}) {
  const { connection, service, ready, reconnected, pending, disabled } = input;
  const complete =
    !connection &&
    ready &&
    reconnected &&
    service !== undefined &&
    connectorServiceConnection(service) === "connected";
  return {
    active: connection !== null && connection.state.kind !== "failed",
    complete,
    unavailable: ready && service === undefined,
    showRefresh: !ready || service === undefined,
    continueDisabled: !ready || disabled || pending || complete,
  };
}

/** Whether the install changed since a `reconnect` began; true without one. */
function useReconnected(
  visit: ConnectorVisit,
  ready: boolean,
  service: EnvironmentConnectorSummary | undefined,
): boolean {
  const { reconnect } = visit;
  const unread = ready && reconnect?.before === "unread";
  const keepInstall = useEffectEvent(() => {
    reconnect?.update({
      before:
        service !== undefined &&
        connectorServiceConnection(service) === "connected"
          ? service.actionSnapshot.install
          : "unconnected",
    });
  });
  useLayoutEffect(() => {
    if (unread) keepInstall();
  }, [unread]);
  if (reconnect === undefined || reconnect.before === "unconnected")
    return true;
  return (
    reconnect.before !== "unread" &&
    !sameInstallSnapshot(service?.actionSnapshot.install, reconnect.before)
  );
}

/**
 * The press that asked for a `reconnect` opens the service's page itself, once;
 * the visit's own button is for opening it again.
 */
function useOpenedByReconnect(
  visit: ConnectorVisit,
  state: { readonly active: boolean; readonly continueDisabled: boolean },
  open: () => void,
): void {
  const { reconnect } = visit;
  const mayOpen =
    reconnect?.opened === false && !state.active && !state.continueDisabled;
  const openPage = useEffectEvent(() => {
    reconnect?.update({ opened: true });
    open();
  });
  useEffect(() => {
    if (mayOpen) openPage();
  }, [mayOpen]);
}

/** A focused Connect visit must never run the row's Disconnect action. */
function ConnectorVisitStep(props: {
  readonly visit: ConnectorVisit;
  readonly name: string;
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly ready: boolean;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onPress: () => void;
  readonly onRetry: () => void;
}): ReactNode {
  const { visit, ready, service, pending } = props;
  const reconnected = useReconnected(visit, ready, service);
  const connection = useConnectorReturn(
    visit.environmentId,
    visit.catalogueId,
    null,
  );
  const state = connectorVisitState({
    connection,
    service,
    ready,
    reconnected,
    pending,
    disabled: props.disabled,
  });
  const { complete } = state;
  const key = connectedEventsKey(service);
  const completion = useRef({ visit, key });
  useLayoutEffect(() => {
    completion.current = { visit, key };
  }, [visit, key]);
  const queries = useQueryClient();
  const label = connectorCatalogueName(visit.catalogueId) ?? visit.catalogueId;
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
  useOpenedByReconnect(visit, state, () => {
    held.current = true;
    props.onPress();
  });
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
      {connection ? <ConnectorReturnControls view={connection} /> : null}
      {state.unavailable ? <span role="status">Unavailable</span> : null}
      {!state.active ? (
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => visit.onReturn(false)}
          >
            Cancel
          </Button>
          {state.showRefresh ? (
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
            disabled={state.continueDisabled}
            onClick={() => {
              if (held.current) return;
              held.current = true;
              props.onPress();
            }}
          >
            Continue in browser{pending ? <MutedAgentSpinner /> : null}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function isGithubConnected(
  github: GithubConnection,
  legacy: readonly ConfigurationConnectorServer[],
) {
  return (
    githubStandsConnected(github.row?.github.accounts ?? []) ||
    legacy.some(
      (server) => connectorConfigured(server) || connectorSwitchedOff(server),
    )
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
      usage={<ConnectorUsage service={github.row} usage={props.usage} />}
    >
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
          disconnect={null}
          catalogue={{
            off: connectorSwitchedOff(server),
            held: false,
            disconnecting: false,
            onDisconnect: null,
            onRemoving: () => undefined,
          }}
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

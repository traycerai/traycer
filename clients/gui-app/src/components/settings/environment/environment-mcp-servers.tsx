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
import {
  CONNECTOR_CATALOGUE,
  type ConnectorCatalogueEntry,
} from "@traycer/protocol/environment/connector-catalogue";
import { useOpenLink } from "@/lib/links/open-link";
import {
  useEnvironmentCloud,
  useEnvironmentHandOver,
} from "@/hooks/environment/use-environment-cloud";
import {
  invalidateBotConnectorSettings,
  readAttemptReturn,
  useDirectConnectorAction,
} from "@/hooks/environment/use-direct-connector-action";
import {
  attemptCurrent,
  attemptRunning,
  endConnectorAttempt,
  liveAttemptSubject,
  startConnectorAttempt,
  startConnectorReturnAttempt,
  type ConnectorAttemptToken,
} from "@/hooks/environment/connector-attempt-owner";
import type {
  EnvironmentCloud,
  EnvironmentCloudSource,
} from "@traycer-clients/shared/environment/environment-cloud";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { teamGithubDashboardUrl } from "@/lib/sandboxes/secrets-dashboard";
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
import type {
  ConnectorServiceActionSnapshot,
  EnvironmentConnectorSummary,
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
  armConnectorPress,
  useConfigurationMcpServerMutations,
  useConfigurationMcpServerSave,
  useConfigurationMcpServersQuery,
  useConnectorAction,
  type EnvironmentMcpServer,
  type McpServerSave,
  type RenderedConnectorFence,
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
  mcpServerSave,
  mcpServerReady,
  type McpServerForm,
} from "./mcp-server-form";
import {
  mcpItemValue,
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

/** An endpoint edit leaves the server's sign-in as it is. */
const UNCHANGED_CREDENTIAL = { kind: "unchanged" } as const;
type ConnectorNextStep = "github";

export function EnvironmentMcpServersPage(): ReactNode {
  const configurationKey = useConfigurationKey();
  const source = useConfigurationSource();
  const services = useConnectorServices(
    source.kind === "pool" ? source.environmentId : null,
  );
  return (
    <EnvironmentMcpServers
      key={`${configurationKey}:${services.viewKey}`}
      services={services}
    />
  );
}

function McpPage(props: { readonly children: ReactNode }): ReactNode {
  return (
    <SettingsPanelShell
      title="Connectors"
      description={undefined}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      {props.children}
    </SettingsPanelShell>
  );
}

/**
 * The tools hand-off this page is waiting on. Its identity is the attempt the
 * hand-off started, so a later press on the same service supersedes this wait
 * in the owner rather than beside it, and every effect the wait issued - the
 * poll's hand-over, the expiry, the page open's own failure - compares that
 * attempt when it would act.
 */
interface ConnectorAttempt {
  readonly serverId: string;
  readonly token: ConnectorAttemptToken;
  readonly expiresAt: number;
  readonly nextStep: ConnectorNextStep | null;
  readonly origin: EnvironmentCloud | null;
}

function liveConnectorAttempt(
  allowed: boolean,
  pending: ConnectorAttempt | null,
): ConnectorAttempt | null {
  if (pending === null || !allowed) return null;
  if (!attemptRunning(pending.token)) return null;
  return pending.origin?.onOriginSignIn() === true ? pending : null;
}

function servicesReadMissing(
  environmentId: string | null,
  data: unknown,
): boolean {
  return environmentId !== null && data === undefined;
}

function connectorServicesGate(props: {
  readonly queryPending: boolean;
  readonly queryError: boolean;
  readonly name: string;
  readonly stopControl: ReactNode;
  readonly onRetryQuery: () => void;
  readonly environmentId: string | null;
  readonly viewAllowed: boolean;
  readonly accessRefused: boolean;
  readonly onRetryServices: () => void;
}): ReactNode {
  if (props.queryPending) {
    return (
      <McpPage>
        <MutedAgentSpinner />
      </McpPage>
    );
  }
  if (props.queryError) {
    return (
      <McpPage>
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
          <TeamReadFailed
            message={mcpReadFailed(props.name)}
            onRetry={props.onRetryServices}
          />
        ) : (
          <MutedAgentSpinner />
        )}
      </McpPage>
    );
  }
  return (
    <McpPage>
      <MutedAgentSpinner />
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
  /** Null outside a pool configuration, which has no service rows to fence. */
  readonly environmentId: string | null;
}

/** One rendered row's fence, which a press turns into an attempt. */
function renderedRowFence(
  combined: RenderedConnectorRows,
  service: EnvironmentConnectorSummary,
): RenderedConnectorFence | null {
  const environmentId = combined.environmentId;
  if (environmentId === null) return null;
  return {
    stamp: {
      catalogueId: service.catalogueId,
      actionSnapshot: service.actionSnapshot,
    },
    read: combined.read,
    environmentId,
  };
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
): RenderedConnectorFence | "pending" | null {
  const row = combined.rows.find((item) => item.catalogueId === catalogueId);
  if (row === undefined || row.tools === null) return null;
  if (row.tools.serverId !== null) return "pending";
  return renderedRowFence(combined, row);
}

/** The selected tools row's rendered fence; "pending" while the two reads disagree. */
function renderedToolsFence(
  combined: RenderedConnectorRows,
  server: ListedServerAddress,
  listed: readonly ListedServerAddress[],
): RenderedConnectorFence | "pending" | null {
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
  return renderedRowFence(combined, service);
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

function connectorActionsHeld(
  uncertain: boolean,
  actionPending: boolean,
  directPending: boolean,
  waiting: boolean,
): boolean {
  return uncertain || actionPending || directPending || waiting;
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
  readonly server: ConfigurationConnectorServer;
  readonly combined: RenderedConnectorRows;
  /** Every server the list read holds, not the searched subset on screen. */
  readonly listed: readonly ConfigurationConnectorServer[];
  readonly combinedUnavailable: boolean;
  readonly connectingServerId: string | null;
  readonly canEdit: boolean;
  readonly pool: boolean;
  readonly actionPending: boolean;
  readonly directPending: boolean;
  readonly waiting: boolean;
  readonly providers: readonly ProviderId[];
  readonly onPress: (
    server: ConfigurationConnectorServer,
    model: ListedConnectorModel,
  ) => void;
  readonly onClearCredential: (server: ConfigurationConnectorServer) => void;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}): ReactNode {
  const model = listedConnectorModel(
    props.server,
    props.combined.rows,
    props.combinedUnavailable,
    props.listed,
  );
  const held = connectorActionsHeld(
    model.uncertain,
    props.actionPending,
    props.directPending,
    props.waiting,
  );
  const service = model.service;
  const fence: RenderedConnectorFence | null =
    service === undefined ? null : renderedRowFence(props.combined, service);
  const listedCanEdit = props.canEdit && !model.uncertain;
  return (
    <li>
      <ListedConnectorStatus
        uncertain={model.uncertain}
        connected={model.connected}
        connecting={props.connectingServerId === props.server.serverId}
      />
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
      <McpServerRow
        server={props.server}
        displayName={connectorDisplayName(props.server)}
        providers={props.providers}
        canEdit={listedCanEdit}
        canToggle={
          !model.uncertain &&
          canToggleConnector(props.server, props.actionPending)
        }
        fence={fence}
        onIssue={props.onIssue}
      />
    </li>
  );
}

function ConnectorWriteDialogs(props: {
  readonly adding: boolean;
  readonly onCloseAdding: () => void;
  readonly fallback: {
    readonly entry: ConnectorCatalogueEntry;
    readonly name: string;
  } | null;
  readonly combined: RenderedConnectorRows;
  readonly listed: readonly ConfigurationConnectorServer[];
  readonly combinedUnavailable: boolean;
  readonly onCloseFallback: () => void;
  readonly editingToken: {
    readonly server: EnvironmentMcpServer;
    readonly enableAfterSave: boolean;
  } | null;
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
      {props.fallback !== null && !props.combinedUnavailable ? (
        <McpServerDialog
          server={null}
          initialEntry={{
            name: props.fallback.name,
            url: props.fallback.entry.url,
          }}
          displayName={props.fallback.entry.name}
          tokenOnly
          fence={renderedAbsenceFence(props.combined, props.fallback.entry.id)}
          onClose={props.onCloseFallback}
        />
      ) : null}
      {editing !== null &&
      (!props.combinedUnavailable ||
        catalogueEntry(editing.server.url) === undefined) ? (
        <McpServerDialog
          server={editing.server}
          lockName={catalogueLabel(editing.server) !== null}
          displayName={connectorDisplayName(editing.server)}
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
  readonly waiting: {
    readonly catalogueId: string;
    readonly token: ConnectorAttemptToken;
  } | null;
  readonly cloudSource: EnvironmentCloudSource | null;
  readonly queries: QueryClient;
  readonly refetch: () => Promise<unknown>;
  readonly onReturned: () => void;
}): void {
  const latest = useRef(input);
  useEffect(() => {
    latest.current = input;
  });
  const token = input.waiting?.token ?? null;
  useEffect(() => {
    if (token === null) return;
    let reading = false;
    const refresh = (): void => {
      const held = latest.current;
      // The attempt's own facts, read now rather than when this listener was
      // placed: a press that superseded this wait leaves nothing to read.
      const subject = liveAttemptSubject(token);
      if (subject === null || reading) return;
      void held.refetch();
      const origin = held.cloudSource?.() ?? null;
      if (origin === null) return;
      reading = true;
      void readAttemptReturn(origin, subject, () => attemptRunning(token)).then(
        (answer) => {
          reading = false;
          const still = liveAttemptSubject(token);
          const settled = latest.current;
          if (still === null) return;
          if (answer.kind === "moved") {
            // The list's own answer that this wait's write is not the one
            // connecting the part: it ends rather than waiting for a return
            // that can only be another press's.
            settled.onReturned();
            void endConnectorAttempt(token, "released");
            return;
          }
          if (answer.kind === "pending" || !origin.onOriginSignIn()) return;
          settled.onReturned();
          void invalidateBotConnectorSettings(settled.queries);
        },
      );
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [token]);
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

function EnvironmentMcpServers({
  services,
}: {
  readonly services: ConnectorServicesResult;
}): ReactNode {
  const [pendingAttempt, setPendingAttempt] = useState<ConnectorAttempt | null>(
    null,
  );
  /** The attempt whose hand-over has run, so the poll runs it once. */
  const handedOver = useRef<number | null>(null);
  const viewAlive = useRef<boolean>(true);
  useLayoutEffect(() => {
    viewAlive.current = true;
    return () => {
      viewAlive.current = false;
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
  const action = useConnectorAction();
  const direct = useDirectConnectorAction();
  const mutateDirect = direct.mutate;
  // Captured in the render the rows below are built from, so every stamp this
  // page sends travels with the answer it was read from.
  const renderedRead = useRenderedConnectorServicesRead(services.answer);
  const pageCurrent = useCallback(
    (): boolean => viewAlive.current && serviceViewAllowed(),
    [serviceViewAllowed],
  );
  const runner = useRunnerHostOrNull();
  const [adding, setAdding] = useState(false);
  const [fallback, setFallback] = useState<{
    entry: ConnectorCatalogueEntry;
    name: string;
  } | null>(null);
  const [editingToken, setEditingToken] = useState<{
    server: EnvironmentMcpServer;
    enableAfterSave: boolean;
  } | null>(null);
  const [search, setSearch] = useState("");
  const [issue, setIssue] = useState<ConfigurationWriteIssue>(null);
  /**
   * The events hand-off this page is waiting on: the attempt that owns the
   * return, and the service it was opened for. A later press on that service
   * supersedes it, so the return read it issued stops counting.
   */
  const [awaitingInstall, setAwaitingInstall] = useState<{
    readonly catalogueId: string;
    readonly token: ConnectorAttemptToken;
  } | null>(null);
  const environmentId = source.kind === "pool" ? source.environmentId : null;
  const startNextStep = useCallback(
    (
      step: ConnectorNextStep | "slack",
      origin: EnvironmentCloud | null,
      actionSnapshot: ConnectorServiceActionSnapshot | null,
    ): void => {
      if (
        !pageCurrent() ||
        origin === null ||
        !origin.onOriginSignIn() ||
        source.kind !== "pool"
      )
        return;
      if (step === "github") {
        if (
          source.configuration !== "team" ||
          source.providerHandle === null ||
          runner === null
        ) {
          setIssue({ kind: "refused", line: CONNECT_FAILED });
          return;
        }
        // The team page is a hand-off like any other: the attempt that owns
        // its return starts before the page opens, so a press made while this
        // one is waiting supersedes it instead of leaving two waits.
        const owedToken = startConnectorReturnAttempt({
          environmentId: source.environmentId,
          catalogueId: "github",
          part: "events",
          serverId: null,
          owed: null,
          lifetime: pageCurrent,
        });
        setAwaitingInstall({ catalogueId: "github", token: owedToken });
        if (!pageCurrent()) return;
        void openLink(
          teamGithubDashboardUrl(runner.signInUrl, source.providerHandle),
          "account",
          null,
        ).catch(() => {
          // A page this attempt no longer owns reports nothing: a later press
          // on the same service has the row, and the wait is its own.
          if (!attemptRunning(owedToken)) return;
          setIssue({ kind: "refused", line: CONNECT_FAILED });
        });
        return;
      }
      if (actionSnapshot === null) {
        setIssue({ kind: "refused", line: CONNECT_FAILED });
        return;
      }
      // The snapshot a start carries is the one the pressed row rendered, so
      // this attempt is armed to the read that row came from.
      const startToken = startConnectorAttempt(
        { environmentId: source.environmentId, catalogueId: step },
        renderedRead,
      );
      mutateDirect(
        {
          kind: "start",
          provider: step,
          environmentId: source.environmentId,
          actionSnapshot,
          token: startToken,
          viewCurrent: pressCurrent(pageCurrent, startToken),
        },
        {
          onSuccess: (result) => {
            // A later press on the same service owns the row by now, and its
            // own return. This one opens nothing and mints nothing over it.
            if (!("url" in result) || !attemptCurrent(startToken)) return;
            // The install page is open: the return is owned by its own
            // attempt, which supersedes the write's.
            setAwaitingInstall({
              catalogueId: step,
              token: startConnectorReturnAttempt({
                environmentId: source.environmentId,
                catalogueId: step,
                part: "events",
                serverId: null,
                owed: null,
                lifetime: pageCurrent,
              }),
            });
          },
          onError: () => {
            // Same rule for the failure: the wait on screen is the later
            // press's, not this one's to clear.
            if (!attemptCurrent(startToken)) return;
            setAwaitingInstall(null);
            setIssue({ kind: "refused", line: CONNECT_FAILED });
          },
        },
      );
    },
    [
      mutateDirect,
      openLink,
      pageCurrent,
      renderedRead,
      runner,
      setIssue,
      setAwaitingInstall,
      source,
    ],
  );
  const resumeAfterTools = useCallback(
    (step: ConnectorNextStep, origin: EnvironmentCloud | null): void => {
      startNextStep(step, origin, null);
    },
    [startNextStep],
  );
  useInstallReturnRefresh({
    waiting: awaitingInstall,
    cloudSource,
    queries,
    refetch: refetchConnectorServices,
    onReturned: () => setAwaitingInstall(null),
  });
  // Every wait this page holds ends with the state that names it, whether it
  // was answered, stopped, expired, superseded, or the view went away.
  useEffect(() => {
    const token = awaitingInstall?.token ?? null;
    if (token === null) return;
    return () => {
      void endConnectorAttempt(token, "released");
    };
  }, [awaitingInstall]);
  useEffect(() => {
    const token = pendingAttempt?.token ?? null;
    if (token === null) return;
    return () => {
      void endConnectorAttempt(token, "released");
    };
  }, [pendingAttempt]);
  const stopWaiting = (): void => {
    // End the attempt in the click itself, not in the cleanup the state change
    // schedules: a hand-over already resolving would otherwise still find this
    // attempt current and finish work the person has just stopped.
    const waiting = pendingAttempt;
    if (waiting !== null) void endConnectorAttempt(waiting.token, "released");
    setPendingAttempt(null);
  };
  useEffect(() => {
    if (pendingAttempt === null) return;
    const token = pendingAttempt.token;
    const timeout = window.setTimeout(
      () => {
        if (!attemptRunning(token)) return;
        // Same as Stop waiting: the deadline ends the attempt here, so a
        // hand-over resolving in the same turn has nothing current to apply.
        void endConnectorAttempt(token, "released");
        setPendingAttempt(null);
      },
      Math.max(0, pendingAttempt.expiresAt - Date.now()),
    );
    return () => window.clearTimeout(timeout);
  }, [pendingAttempt]);
  const pending = pendingServerState(query.data, livePending?.serverId ?? null);
  const listedConnected = pending.connected;
  const connecting = listedConnected ? null : livePending;
  useSignedInAttemptRefresh(
    listedConnected ? (livePending?.token.minted ?? null) : null,
    refetchConnectorServices,
  );
  const activationReady = pending.activationReady;
  useEffect(() => {
    if (!activationReady || environmentId === null || livePending === null)
      return;
    if (livePending.origin === null || !livePending.origin.onOriginSignIn())
      return;
    const token = livePending.token;
    if (handedOver.current === token.minted) return;
    handedOver.current = token.minted;
    void handOver(environmentId).finally(() => {
      // The hand-over resolved: it finishes this wait only while this is still
      // the service's attempt and the view it was started on is still here, so
      // one superseded by a later press, stopped, expired or left behind
      // writes nothing and starts no owed step.
      if (!attemptRunning(token) || !pageCurrent()) return;
      setPendingAttempt(null);
      void invalidateBotConnectorSettings(queries);
      void refetchConnectorServices();
      if (livePending.nextStep !== null) {
        resumeAfterTools(livePending.nextStep, livePending.origin);
      }
    });
  }, [
    activationReady,
    livePending,
    environmentId,
    handOver,
    pageCurrent,
    queries,
    resumeAfterTools,
    refetchConnectorServices,
  ]);
  if (
    query.isPending ||
    query.isError ||
    (environmentId !== null && !serviceViewAllowed())
  ) {
    return connectorServicesGate({
      queryPending: query.isPending,
      queryError: query.isError,
      name,
      stopControl:
        query.isError && livePending !== null ? (
          <Button type="button" variant="ghost" onClick={stopWaiting}>
            Stop waiting
          </Button>
        ) : null,
      onRetryQuery: () => void query.refetch(),
      environmentId,
      viewAllowed: serviceViewAllowed(),
      accessRefused: services.accessRefused,
      onRetryServices: () => void refetchConnectorServices(),
    });
  }
  const servicesNotice = connectorServicesNotice(environmentId, services, name);
  const combinedUnavailable = servicesReadMissing(environmentId, services.data);
  const combined: RenderedConnectorRows = {
    rows: connectorServiceRows(services),
    read: renderedRead,
    environmentId,
  };
  const matches = (text: string): boolean =>
    text.toLowerCase().includes(search.trim().toLowerCase());
  const servers = query.data
    .filter(
      (server) =>
        matches(server.name) ||
        matches(connectorDisplayName(server)) ||
        (server.url !== null && matches(server.url)),
    )
    .toSorted(
      (a, b) => Number(connectorConfigured(b)) - Number(connectorConfigured(a)),
    );
  const available = CONNECTOR_CATALOGUE.filter(
    (entry) => matches(entry.name) || matches(entry.category),
  ).filter((entry) => {
    const service = combined.rows.find((row) => row.catalogueId === entry.id);
    if (environmentId !== null) {
      return (
        service !== undefined &&
        !query.data.some(
          (server) => server.serverId === service.tools?.serverId,
        )
      );
    }
    return !query.data.some((server) =>
      sameConnectorUrl(server.url, entry.url),
    );
  });
  const editCreatedToken = (serverId: string): void => {
    void query
      .refetch()
      .then((result) => {
        // This read was issued for a press on this view; a page that has gone
        // away writes nothing back to it.
        if (!pageCurrent()) return;
        const server = result.data?.find((row) => row.serverId === serverId);
        if (server === undefined) {
          setIssue({
            kind: "refused",
            line: "Couldn't read this connector. Try again.",
          });
          return;
        }
        setEditingToken({ server, enableAfterSave: true });
      })
      .catch(() => {
        if (!pageCurrent()) return;
        setIssue({
          kind: "refused",
          line: "Couldn't read this connector. Try again.",
        });
      });
  };
  const noteRefusal = (
    result: {
      readonly reason: string | null;
      readonly serverId: string | null;
    },
    next: Parameters<typeof action.mutate>[0],
  ): boolean => {
    if (
      result.reason === "oauth_client_unconfigured" &&
      next.kind === "create"
    ) {
      if (result.serverId === null)
        setFallback({ entry: next.entry, name: next.name });
      else editCreatedToken(result.serverId);
      return true;
    }
    if (result.reason === null) return false;
    if (
      result.reason === "oauth_client_unconfigured" &&
      next.kind === "connect"
    ) {
      const server = query.data.find((row) => row.serverId === next.serverId);
      if (server !== undefined) {
        setEditingToken({
          server,
          enableAfterSave: true,
        });
      }
      return true;
    }
    if (
      result.reason === "connector_credential_conflict" &&
      next.kind === "connect"
    ) {
      const server = query.data.find((row) => row.serverId === next.serverId);
      if (server !== undefined) {
        setEditingToken({
          server,
          enableAfterSave: false,
        });
      }
      setIssue({
        kind: "refused",
        line: "Remove the existing credential before connecting.",
      });
      return true;
    }
    setIssue({
      kind: "refused",
      line: next.kind === "disconnect" ? DISCONNECT_FAILED : CONNECT_FAILED,
    });
    return true;
  };
  const run = (
    next: Parameters<typeof action.mutate>[0],
    nextStep: ConnectorNextStep | null,
  ): void => {
    const origin = cloudSource?.() ?? null;
    /**
     * The browser page this write asked for: the attempt that owns its
     * return, keyed by the service it is for, the wait that return is read
     * under, and the open itself. A server the combined list offers no row
     * for keys its own, since no service row can name it.
     */
    const openToolsPage = (
      url: string,
      serverId: string,
      pressOrigin: NonNullable<typeof origin>,
    ): void => {
      const token = startConnectorReturnAttempt({
        environmentId: next.environmentId,
        catalogueId:
          next.kind === "create"
            ? next.entry.id
            : (next.fence?.stamp.catalogueId ?? `server:${serverId}`),
        part: "tools",
        serverId,
        owed: nextStep === "github" ? { kind: "github-team" } : null,
        lifetime: pageCurrent,
      });
      setPendingAttempt({
        serverId,
        token,
        expiresAt: Date.now() + 10 * 60 * 1000,
        nextStep,
        origin: pressOrigin,
      });
      if (!pageCurrent()) return;
      void openLink(url, "auth", null).catch(() => {
        if (!attemptRunning(token)) return;
        setPendingAttempt(null);
        setIssue({ kind: "refused", line: CONNECT_FAILED });
      });
    };
    action.mutate(next, {
      onSuccess: (result) => {
        const press = next.fence?.token ?? null;
        // A press whose row a later one took publishes nothing and starts
        // nothing: no line, no wait, no return attempt minted over that
        // press's own, no page opened.
        if (press !== null && !attemptCurrent(press)) return;
        if (!pageCurrent() || origin === null || !origin.onOriginSignIn())
          return;
        if (noteRefusal(result, next)) return;
        setIssue(null);
        if (result.authorizationUrl === null) void refetchConnectorServices();
        if (result.authorizationUrl !== null && result.serverId !== null) {
          openToolsPage(result.authorizationUrl, result.serverId, origin);
        } else if (nextStep !== null) {
          resumeAfterTools(nextStep, origin);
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
    if (catalogueId !== null && !managedWithoutTools) {
      const token = startConnectorAttempt(
        { environmentId, catalogueId },
        renderedRead,
      );
      mutateDirect(
        {
          kind: "disconnect",
          environmentId,
          catalogueId,
          actionSnapshot: service.actionSnapshot,
          token,
          viewCurrent: pressCurrent(pageCurrent, token),
        },
        {
          // A disconnect a later press superseded says nothing at all:
          // neither a failure line, nor a clear of what that press shows.
          onSuccess: () => {
            if (!attemptCurrent(token)) return;
            setIssue(null);
          },
          onError: () => {
            if (!attemptCurrent(token)) return;
            setIssue({ kind: "refused", line: DISCONNECT_FAILED });
          },
        },
      );
      return;
    }
    const toolsServerId = service.tools?.serverId ?? null;
    if (toolsServerId === null) return;
    const fence = renderedRowFence(combined, service);
    run(
      {
        kind: "disconnect",
        environmentId,
        serverId: toolsServerId,
        fence: fence === null ? null : armConnectorPress(fence),
      },
      null,
    );
  };
  const runService = (
    service: EnvironmentConnectorSummary,
    entry: ConnectorCatalogueEntry | undefined,
  ): void => {
    if (environmentId === null) return;
    const step = unifiedConnectStep(service);
    if (step.kind === "done") {
      disconnectService(service, environmentId);
      return;
    }
    if (step.kind === "unavailable") return;
    if (step.kind === "tools") {
      const rendered = renderedRowFence(combined, service);
      // One press, one attempt: both branches below send under the same one.
      const fence = rendered === null ? null : armConnectorPress(rendered);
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
            current: pressCurrent(pageCurrent, fence?.token ?? null),
          },
          step.next,
        );
      }
      return;
    }
    startNextStep(
      step.kind === "github-team" ? "github" : step.provider,
      cloudSource?.() ?? null,
      step.kind === "start" ? service.actionSnapshot : null,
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
        setEditingToken({ server, enableAfterSave: true });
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
    const rendered = renderedToolsFence(combined, server, query.data);
    if (source.kind !== "pool" || rendered === "pending") return;
    run(
      {
        kind: "disconnect",
        environmentId: source.environmentId,
        serverId: server.serverId,
        fence: rendered === null ? null : armConnectorPress(rendered),
      },
      null,
    );
  };
  return (
    <McpPage>
      <section className="flex flex-col gap-3" aria-label="Connectors">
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
        <Input
          aria-label="Search connectors"
          placeholder="Search connectors"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <EmptyConnectorHostLine
          empty={query.data.length === 0}
          providers={providers}
        />
        {servers.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {servers.map((server) => (
              <ListedConnectorRow
                key={server.serverId}
                server={server}
                combined={combined}
                listed={query.data}
                combinedUnavailable={combinedUnavailable}
                connectingServerId={connecting?.serverId ?? null}
                canEdit={canEdit}
                pool={source.kind === "pool"}
                actionPending={action.isPending}
                directPending={direct.isPending}
                waiting={livePending !== null}
                providers={providers}
                onPress={pressListedConnector}
                onClearCredential={clearListedCredential}
                onIssue={setIssue}
              />
            ))}
          </ul>
        ) : null}
        <ul className="flex flex-col gap-2">
          {available.map((entry) => {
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
            return (
              <li
                key={entry.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-border/60 p-3"
              >
                <span className="flex min-w-0 items-center gap-3">
                  <ServerLetter name={entry.name} />
                  <span>{entry.name}</span>
                </span>
                {connected ? <span role="status">Connected</span> : null}
                {canEdit && source.kind === "pool" ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={
                      action.isPending ||
                      direct.isPending ||
                      livePending !== null ||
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
                        setFallback({ entry, name });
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
                ) : null}
              </li>
            );
          })}
        </ul>
        <ConnectorWriteDialogs
          adding={adding}
          onCloseAdding={() => setAdding(false)}
          fallback={fallback}
          combined={combined}
          listed={query.data}
          combinedUnavailable={combinedUnavailable}
          onCloseFallback={() => setFallback(null)}
          editingToken={editingToken}
          onIssue={setIssue}
          onCloseEditing={() => setEditingToken(null)}
        />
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
  if (isManagedElsewhere(service.events)) {
    return (
      service.catalogueId !== "github" ||
      (connectorServiceConnected(service) && service.tools === null)
    );
  }
  return (
    service.catalogueId === "github" &&
    service.events.status !== "connected" &&
    service.tools?.status === "connected"
  );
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

function connectorServicesNotice(
  environmentId: string | null,
  services: ConnectorServicesResult,
  name: string,
): ReactNode {
  if (environmentId === null || services.data !== undefined) return null;
  if (!services.isError) return <MutedAgentSpinner />;
  return (
    <TeamReadFailed
      message={mcpReadFailed(name)}
      onRetry={() => void services.refetch()}
    />
  );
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

/**
 * What a write asks between its own sends: the view it was pressed on is
 * still there, and no later press has taken its row. A send is an act, not a
 * result, so an attempt that has ended asks nothing further.
 */
function pressCurrent(
  pageCurrent: () => boolean,
  token: ConnectorAttemptToken | null,
): () => boolean {
  if (token === null) return pageCurrent;
  return () => pageCurrent() && attemptRunning(token);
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
  readonly server: EnvironmentMcpServer;
  readonly displayName: string;
  readonly providers: readonly ProviderId[];
  readonly canEdit: boolean;
  readonly canToggle: boolean;
  readonly fence: RenderedConnectorFence | null;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}): ReactNode {
  const { server } = props;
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
  const pending =
    setEnabled.isPending ||
    fencedSetEnabled.isPending ||
    remove.isPending ||
    fencedRemove.isPending;
  const removeOpen = props.canEdit && confirming;
  const status =
    open && detail !== null
      ? detail
      : collapsedServerStatus(server, using, props.providers.length);
  return (
    <div className="rounded-lg border border-border/60">
      <div className="flex items-center justify-between gap-3 p-3">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
          aria-expanded={open}
          onClick={() => {
            setDetail(null);
            setOpen((current) => !current);
          }}
        >
          <ServerLetter name={props.displayName} />
          <span className="min-w-0">
            <span className="block truncate text-ui-sm font-medium">
              {props.displayName}
            </span>
            <ServerStatus enabled={enabled} line={status} />
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-2">
          {props.canEdit ? (
            <Switch
              aria-label={props.displayName}
              checked={enabled}
              disabled={pending || !props.canToggle}
              onCheckedChange={(next) => {
                if (source.kind !== "pool") return;
                const failed = (error: HostRpcError): void =>
                  toastFromHostError(
                    error,
                    serverSwitchFailed(props.displayName, next),
                  );
                // A switch answers a configuration write, not an item write:
                // it has no conflict to show.
                const line = (
                  result: EnvironmentConfigurationWriteResponse,
                ): void =>
                  props.onIssue(
                    switchIssue(result, name, props.displayName, next),
                  );
                if (props.fence === null) {
                  setEnabled.mutate(
                    {
                      environmentId: source.environmentId,
                      serverId: server.serverId,
                      enabled: next,
                    },
                    { onSuccess: line, onError: failed },
                  );
                  return;
                }
                const fence = armConnectorPress(props.fence);
                fencedSetEnabled.mutate(
                  {
                    environmentId: source.environmentId,
                    serverId: server.serverId,
                    enabled: next,
                    fence,
                  },
                  {
                    onSuccess: (
                      result: EnvironmentConfigurationWriteResponse,
                    ) => {
                      // A later press owns the row by the time a superseded
                      // switch answers, so this one says nothing at all: a
                      // line would land on that press's row, and clearing one
                      // would take away what it is showing.
                      if (!attemptCurrent(fence.token)) return;
                      line(result);
                    },
                    onError: (error: HostRpcError) => {
                      // A press whose row a later one took reports nothing,
                      // its failure included.
                      if (!attemptCurrent(fence.token)) return;
                      failed(error);
                    },
                  },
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
          const line = (result: EnvironmentConfigurationWriteResponse): void =>
            props.onIssue(
              typedWriteIssue(result, "Couldn't remove this server."),
            );
          const close = (): void => setConfirming(false);
          if (props.fence === null) {
            remove.mutate(
              {
                environmentId: source.environmentId,
                serverId: server.serverId,
              },
              { onSuccess: line, onSettled: close },
            );
            return;
          }
          const fence = armConnectorPress(props.fence);
          fencedRemove.mutate(
            {
              environmentId: source.environmentId,
              serverId: server.serverId,
              fence,
            },
            {
              onSuccess: (result: EnvironmentConfigurationWriteResponse) => {
                // As with the switch: a removal a later press superseded
                // reports nothing on the row that press now owns.
                if (!attemptCurrent(fence.token)) return;
                line(result);
              },
              onSettled: close,
            },
          );
        }}
      />
      {open ? (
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

function ServerLetter(props: { readonly name: string }): ReactNode {
  return (
    <span
      aria-hidden
      className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-foreground/6 text-ui-sm font-semibold text-muted-foreground"
    >
      {props.name.trim().slice(0, 1).toUpperCase()}
    </span>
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

/**
 * One provider's tools of a server, each with its switch, as the viewing host
 * reports them. A tool's switch writes the server's item.
 */
export function McpServerTools(props: {
  readonly server: EnvironmentMcpServer;
  readonly providerId: ProviderId;
  readonly canEdit: boolean;
  readonly showProvider: boolean;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}): ReactNode {
  const source = useConfigurationSource();
  const { putItem } = useConfigurationMcpServerMutations();
  const item = props.server.item;
  const hostId = useAddressableHostId();
  const list = useProvidersMcpList({
    providerId: props.providerId,
    scope: "global",
    workspaceRoot: null,
    enabled: item !== null && props.providerId !== "antigravity",
    pollWhilePending: false,
  });
  if (item === null) return null;
  const harness = providerIdToGuiHarnessId(props.providerId);
  const reported = list.data?.servers.find((row) => row.name === item.key);
  const tools = reported?.tools ?? [];
  const label = providerDisplayName(props.providerId);
  return (
    <div className="flex flex-col gap-2">
      {props.showProvider ? (
        <h4 className="text-ui-xs font-medium">{label}</h4>
      ) : null}
      {list.isPending ? <MutedAgentSpinner /> : null}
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
        const enabled = item.toolToggles[harness]?.[tool.name] ?? tool.enabled;
        return (
          <div
            key={tool.name}
            className="flex items-center justify-between gap-3"
          >
            <span className="min-w-0 wrap-anywhere text-ui-sm">
              {tool.name}
            </span>
            <Switch
              aria-label={`${connectorDisplayName(props.server)} ${label} ${tool.name}`}
              checked={enabled}
              disabled={!props.canEdit || putItem.isPending}
              onCheckedChange={(next) => {
                if (source.kind !== "pool") return;
                putItem.mutate(
                  {
                    environmentId: source.environmentId,
                    kind: "mcp_server",
                    key: item.key,
                    os: null,
                    value: mcpItemValue(
                      props.server,
                      {
                        ...item.toolToggles,
                        [harness]: {
                          ...item.toolToggles[harness],
                          [tool.name]: next,
                        },
                      },
                      item.offFor,
                    ),
                    revision: item.revision,
                    from: null,
                  },
                  {
                    onSuccess: (result) =>
                      props.onIssue(configurationWriteIssue(result)),
                  },
                );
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
  readonly fence: RenderedConnectorFence | null;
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
  readonly fence: RenderedConnectorFence | null;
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
  fence: RenderedConnectorFence | null,
): McpServerSave | null {
  const form = formForEndpoint(server, endpoint);
  // The attempt starts only once this save is going out: a press that answers
  // nothing supersedes nothing.
  if (!mcpServerReady(form, UNCHANGED_CREDENTIAL)) return null;
  return mcpServerSave(
    form,
    server,
    environmentId,
    fence === null ? null : armConnectorPress(fence),
  );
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

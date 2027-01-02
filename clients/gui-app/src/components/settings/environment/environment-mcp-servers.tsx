import { useItemContext, itemVisit } from "./scoped-items";
import { ItemFailure } from "./item-sharing";
import { ScopedConnectors } from "./scoped-connectors";
import { RemovalResults, type Batches } from "./use-bot-removal";
import type { OverlayActivation } from "@/components/ui/overlay-focus-return";
import { useConnectorServiceRereads } from "@/hooks/environment/use-connector-service-rereads";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import {
  useGithubConnect,
  type GithubChoice,
} from "@/hooks/environment/use-github-connect";
import { GithubAccountsStatus, GithubVisitRow } from "./github-connector-row";
import { GithubConnectWindows } from "./github-questions";
import {
  CANCEL_APPROVAL_FAILED,
  useCancelConnectorApproval,
} from "@/hooks/environment/use-cancel-connector-approval";
import { useSlackServiceQuery } from "@/hooks/environment/use-slack-service-query";
import {
  useConnectorPageUsage,
  type ConnectorUsageRead,
} from "@/hooks/bot-connectors/use-connector-usage-query";
import type { JiraAppBot } from "@/hooks/bot-connectors/use-jira-app-bots-query";
import { useGitlabAccountsIn } from "@/hooks/environment/use-gitlab-projects";
import { useHostOverridesSummaryReadQuery } from "@/hooks/environment/use-host-overrides-summary-query";
import { useEnvironmentReachLine } from "./environment-reach-line";
import {
  connectorDifferencesByServer,
  firstByHostId,
  useEnvironmentOverrideHosts,
} from "./environment-host-controls-model";
import { useConfigurationKey } from "@/components/settings/environment/use-configuration-key";
import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ConnectorMark } from "@/components/settings/environment/connector-mark";
import {
  CONNECTOR_CATALOGUE,
  connectorCatalogueName,
  connectorOffered,
  isGithubMcpUrl,
  type ConnectorCatalogueEntry,
} from "@traycer/protocol/environment/connector-catalogue";
import {
  githubConnectTrip,
  hasBotsInJira,
  isManagedElsewhere,
  ownedCatalogueId,
  targetConnectStep,
  unifiedConnectStep,
} from "./connector-selection";
import { AddToTeamButton } from "./add-to-team-button";
import {
  ConnectorScope,
  useSettingsConnect,
  type ConnectorTrip,
} from "./scoped-connector-context";
import { useConnectorReturn } from "./use-connector-return";
import { ConnectorReturnCancel } from "./connector-return-controls";
import { VisitAttempt, VisitWaysOn } from "./connector-visit-refusal";
import {
  type ConnectorPress,
  type ReturnView,
  canCancelReturn,
  connectorKey,
  dismissFailedReturn,
  environmentReturns,
  returnView,
  subscribeReturns,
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
  type ConnectorServicesResult,
} from "@/hooks/environment/use-connector-services";
import { notifyManager, useQueryClient } from "@tanstack/react-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  connectorServiceConnection,
  type EnvironmentConnectorSummary,
  type GithubConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import {
  gitlabAccountsStay,
  CONNECTOR_LIST_COPY,
} from "@traycer/protocol/environment/connector-list";
import { linearDisconnectQuestion } from "@traycer/protocol/environment/linear-standing";
import { githubAccountView } from "@traycer/protocol/environment/github-account-view";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  configurationMcpServersKey,
  useConfigurationMcpServersQuery,
  useConfigurationMcpServersReading,
  useConnectorAction,
  type ConnectorAction,
  type GuardedConnectorFence,
} from "@/hooks/environment/team/use-mcp-servers";
import type { McpServerEnableOutcome } from "@traycer-clients/shared/environment/configuration-custom-connectors";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import { isHostTransportFailure } from "@/lib/host-error-toast";
import { useOpenLink } from "@/lib/links/open-link";
import {
  useCanEditConfiguration,
  useCanEditConfigurationNow,
  useConfigurationEnvironmentId,
  useConfigurationIsPersonal,
  useConfigurationSource,
} from "./configuration-source";
import { ConfigurationWriteFeedback } from "./configuration-write-feedback";
import type { ConfigurationWriteIssue } from "./configuration-write-issue";
import { StoppingBots } from "./connector-bots";
import { ConnectorList, ConnectorListControls } from "./connector-list";
import { NewBotWindowHost } from "./new-bot-window";
import {
  connectorApprovalWait,
  type ConnectorApprovalWait,
} from "./connector-approval";
import {
  AskedJiraBot,
  DisconnectJiraDialog,
  type JiraBotAsked,
} from "./jira-bots";
import {
  useFollowedJiraRow,
  useJiraBotsWaiting,
} from "./use-jira-bots-waiting";
import {
  botsStopping,
  attemptFailure,
  availableConnectorName,
  catalogueEntry,
  catalogueLabel,
  connectorDisplayName,
  connectorPageListings,
  endsOwnLinear,
  matchesSearch,
  listedConnectorModel,
  offeredServices,
  renderedAbsenceFence,
  renderedToolsFence,
  rowUnsure,
  serverListingKey,
  serviceActionUnavailable,
  toolsReadsDisagree,
  type ConnectorEnds,
  type ConnectorListing,
  type ListedConnectorModel,
  type RenderedConnectorRows,
} from "./connector-list-model";
import { subscribeConnectorReveal } from "@/stores/settings/connectors-page-store";
import { CONNECT_FAILED, connectRefusalLine } from "./connector-refusal";
import type { ConnectorRowPage } from "./connector-settled-row";
import {
  EnvironmentConnectorList,
  GithubAlone,
  type GithubListing,
} from "./environment-connector-list";
import {
  AddConnectorDialog,
  ConnectorKeyDialog,
  EditConnectorDialog,
} from "./mcp-server-dialog";
import type { ConnectorFormTarget } from "./use-custom-connector-form";
import {
  useConfigurationName,
  useKnownConfigurationName,
  useMcpProviders,
} from "./mcp-servers-model";
import { dropSecondPress } from "./drop-second-press";
import {
  disconnectReach,
  disconnectTitle,
  connectorsReadFailed,
} from "./mcp-skills-copy";
import { FunnyMessagesRow } from "./funny-messages-row";
import { RemoveServerDialog } from "./remove-server-dialog";
import { TeamReadFailed } from "./team-read-failed";
import { McpToolPolling } from "./connector-tool-reads";
import {
  ownAppsListings,
  ownTeamsConnection,
  teamsBots,
  teamsDisconnectReach,
  type TeamsRowConnection,
} from "./teams-connection-model";
import { TeamsVisitStanding } from "./teams-connection-row";
import { useDropLinkOnClose, useFirstBotPicker } from "./use-first-bot-picker";
import {
  DISCONNECT_FAILED,
  useServersDuringWrite,
  useServerDisconnect,
} from "./use-server-writes";
import {
  useTeamsListing,
  type TeamsListing,
  type TeamsListingRead,
} from "./use-teams-listing";

interface ConnectorVisit {
  readonly catalogueId: string;
  readonly environmentId: string;
  /** True once per visit, however often its page is drawn or read again. */
  readonly claimStart: () => boolean;
  readonly onReturn: (connected: boolean) => void;
  readonly onConnected?: (
    eventsInstallKey: string | null,
    github: GithubChoice | null,
  ) => void;
}

/** Settings › Connectors, for the picked configuration. */
export function McpServersSettingsPanel(): ReactNode {
  return <EnvironmentMcpServersPage />;
}

export function EnvironmentMcpServersPage(props: {
  readonly visit?: ConnectorVisit;
}): ReactNode {
  const ctx = useItemContext();
  if (ctx === "blocked") return <ItemFailure retry={null} />;
  const page = <ConnectorPage {...props} />;
  return ctx ? (
    <ScopedConnectors key={itemVisit(ctx)} ctx={ctx}>
      {page}
    </ScopedConnectors>
  ) : (
    page
  );
}

function ConnectorPage(props: { readonly visit?: ConnectorVisit }): ReactNode {
  const configurationKey = useConfigurationKey();
  const source = useConfigurationSource();
  const environmentId = source.kind === "pool" ? source.environmentId : null;
  const services = useConnectorServices(environmentId);
  // The view below is drawn anew when the sign-in moves; the page stays open.
  useDropLinkOnClose(props.visit === undefined ? environmentId : null);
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
  const page = (
    <BotRemovalResults key={`${configurationKey}:${services.viewKey}`}>
      <EnvironmentMcpServers services={services} visit={props.visit} />
    </BotRemovalResults>
  );
  if (props.visit !== undefined) return page;
  return <NewBotWindowHost>{page}</NewBotWindowHost>;
}

/** A usage outage closes the list. Keep only keys and outcomes on the page,
 * so names and permissions always come from the rows that return. */
function BotRemovalResults({ children }: { readonly children: ReactNode }) {
  const state = useState<Batches>(new Map());
  return <RemovalResults value={state}>{children}</RemovalResults>;
}

/** An owner on GitHub has a request, and nobody here can take it further. */
function waitsForOwner({ github }: GithubConnectorSummary): boolean {
  return github.accounts.some(
    (account) =>
      account.status === "awaiting_approval" &&
      githubAccountView(account, github, null).action === null,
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
  const button = useRef<HTMLButtonElement>(null);
  // As in `ConnectorVisitStep`: the press that opened this window is Connect's.
  const startVisit = useEffectEvent(() => {
    if (!visit.claimStart()) return;
    const { row, connect } = connection;
    if (row === undefined) return;
    if (githubConnectTrip(row) !== null && waitsForOwner(row)) return;
    // Whatever has the focus now gets it back after a Cancel.
    button.current?.focus();
    connect();
  });
  useEffect(() => {
    if (ready && canEdit) startVisit();
  }, [ready, canEdit]);
  // A read somebody waits for draws the row anew, and the old Connect's focus
  // falls to the window. Nobody loses their place in a field or the list.
  useEffect(() => {
    const connect = button.current;
    if (ready && connect !== null && document.activeElement?.contains(connect))
      connect.focus();
  }, [ready]);
  return (
    <McpPage headerControls={null}>
      {matches ? <GithubConnectWindows connection={connection} /> : null}
      {matches && (ready || connection.busy || connection.message !== null) ? (
        <GithubVisitRow
          connection={connection}
          connectButton={button}
          canEdit={canEdit ? ready || connection.busy : false}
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
  readonly headerControls: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const reachLine = useEnvironmentReachLine({
    localHostName: null,
    usedOnHostName: null,
  });
  return (
    <SettingsPanelShell
      title={CONNECTOR_LIST_COPY.title}
      description={reachLine ?? undefined}
      descriptionIncludesScope={reachLine !== null}
      headerControls={props.headerControls}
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

/**
 * Whether the server list is being read. A read's end draws; its start draws
 * only with `drawsStart`, for whoever must not act on the list during one.
 */
function useServerListReading(
  environmentId: string | null,
  drawsStart: boolean,
): boolean {
  const queries = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const entryHash = queries.defaultQueryOptions({
    queryKey: configurationMcpServersKey(environmentId ?? "", viewerId),
  }).queryHash;
  const readingNow = useCallback(
    () => queries.getQueryCache().get(entryHash)?.state.fetchStatus !== "idle",
    [queries, entryHash],
  );
  const subscribe = useCallback(
    (onChange: () => void) => {
      // The notice comes a turn after its event, when a read may have started.
      const notify = notifyManager.batchCalls(() => {
        if (drawsStart || !readingNow()) onChange();
      });
      return queries.getQueryCache().subscribe(({ query }) => {
        if (query.queryHash === entryHash) notify();
      });
    },
    [queries, entryHash, readingNow, drawsStart],
  );
  // A read can start and end before the notice of its start: then only what it
  // left behind tells that there was one.
  const entryNow = () =>
    drawsStart ? queries.getQueryCache().get(entryHash)?.state : undefined;
  useSyncExternalStore(subscribe, entryNow, entryNow);
  return useSyncExternalStore(subscribe, readingNow, readingNow);
}

function connectorGateRead(input: {
  readonly services: ConnectorServicesResult;
  readonly serverListSuccess: boolean;
  readonly serverListReading: boolean;
  readonly environmentId: string | null;
  readonly gateFailure: GateFailure | null;
  readonly failedRow: ReturnView | null;
  readonly connectRefusal: SavedConnectRefusal | null;
  readonly environmentName: string | null;
}) {
  const {
    services,
    serverListSuccess,
    serverListReading,
    environmentId,
    gateFailure,
    failedRow,
    connectRefusal,
  } = input;
  // Cached success during a refresh can still turn into a read error on either query.
  const rowsSettled =
    services.isSuccess &&
    services.fetchStatus === "idle" &&
    serverListSuccess &&
    !serverListReading;
  return {
    settledSequence: rowsSettled ? services.answer?.sequence : undefined,
    refusal:
      gateFailure &&
      gateFailure.environmentId === environmentId &&
      failedRow === gateFailure.failed
        ? {
            line: attemptFailure(failedRow, {
              catalogueId: gateFailure.catalogueId,
              name: failedRow.name,
              environment: input.environmentName,
              connectorsUrl: null,
            }).line,
            origin: gateFailure.origin,
          }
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
    environmentReturns(environmentId),
  ).filter((view) => !view.github && canCancelReturn(view));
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
  readonly github: {
    /** GitHub alone: its accounts are read apart from the servers. */
    readonly row: ReactNode;
    /** What it asks. A read that is only under way leaves its windows open. */
    readonly windows: ReactNode;
  } | null;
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
      <McpPage headerControls={null}>
        <div className="flex min-w-0 flex-col gap-6">
          {refusal}
          <TeamReadFailed
            message={connectorsReadFailed(props.name)}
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
          {/* A failed tools read still leaves the authorized accounts usable. */}
          {props.viewAllowed && !props.accessRefused ? (
            <>
              {props.github?.windows}
              {props.github?.row}
            </>
          ) : null}
        </div>
      </McpPage>
    );
  }
  return (
    <McpPage headerControls={null}>
      {props.accessRefused ? (
        <>
          {refusal}
          <TeamReadFailed
            message={connectorsReadFailed(props.name)}
            onRetry={props.onRetryServices}
          />
        </>
      ) : (
        <>
          {props.viewAllowed ? props.github?.windows : null}
          <SettingsPageLoading>Loading connectors…</SettingsPageLoading>
        </>
      )}
    </McpPage>
  );
}

/** What a write of the page's own is changing. */
function changingConnectors(
  action: {
    readonly isPending: boolean;
    readonly variables: ConnectorAction | undefined;
  },
  disconnectingKey: string | null,
) {
  const running = action.isPending ? action.variables : undefined;
  return {
    writing: action.isPending || disconnectingKey !== null,
    addingKey: running?.kind === "create" ? running.entry.id : null,
  };
}

interface NewTokenConnector {
  readonly trip?: ConnectorTrip;
  readonly entry: ConnectorCatalogueEntry;
  readonly name: string;
  readonly failed: ReturnView | null;
  /** The button pressed, where focus returns. Null: the press had none. */
  readonly opener: HTMLElement | null;
}

interface ExistingTokenConnector {
  readonly server: ConfigurationConnectorServer;
  readonly enableAfterSave: boolean;
  readonly failed: ReturnView | null;
  readonly opener: HTMLElement | null;
}

/** A connector somebody adds themselves, from the button they pressed. */
interface CustomConnector {
  readonly trip?: ConnectorTrip;
  /** What the form starts with. */
  readonly text: string;
  readonly activation: OverlayActivation;
}

function tripForForm(
  opener: HTMLElement | "form" | null,
  adding: CustomConnector | null,
) {
  return opener === "form" ? adding?.trip : undefined;
}

function SetupPicker() {
  return use(ConnectorScope)?.picker;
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
  /** The service and the tools server it ends, as the pressed row held them. */
  readonly ends: ConnectorEnds;
  /** The tools server whose pasted credential the question also speaks of. */
  readonly server: ConfigurationConnectorServer | null;
  readonly name: string;
  /** It is the environment's own Linear, which asks in its own words. */
  readonly linear: boolean;
  /** The service whose bots in Jira it ends too. */
  readonly jira: {
    readonly service: EnvironmentConnectorSummary;
    readonly environmentId: string;
  } | null;
  /** The bots it stops. Null where the read couldn't tell. */
  readonly bots: readonly ConnectorUsageBot[] | null;
  /** What it costs, where more is known than the usual words say. */
  readonly reach: string | null;
  /** The button pressed, where focus returns. Null: the press had none. */
  readonly opener: HTMLElement | null;
  readonly send: () => void;
}

/** What one of the page's own forms last saved. */
interface SavedByForm {
  readonly count: number;
  readonly target:
    | { readonly key: string }
    | { readonly serverId: string; readonly name: string }
    | null;
}

const NOTHING_SAVED: SavedByForm = { count: 0, target: null };

/** The listing of what was saved, once it reads as it was saved. */
function savedIn(
  listings: readonly ConnectorListing[],
  target: SavedByForm["target"],
): ConnectorListing | undefined {
  if (target === null) return undefined;
  if ("key" in target) return listings.find(({ key }) => key === target.key);
  return listings.find(
    ({ server }) =>
      server?.serverId === target.serverId && server.name === target.name,
  );
}

/**
 * What was last saved, and the key of its row once it is read. A search that
 * would hide the row is cleared at once.
 */
function useSavedRow(
  listings: readonly ConnectorListing[],
  search: string,
  setSearch: (value: string) => void,
): {
  readonly count: number;
  readonly connector: string | null;
  readonly note: (
    target: SavedByForm["target"],
    words: readonly string[] | null,
  ) => void;
} {
  const [saved, setSaved] = useState<SavedByForm>(NOTHING_SAVED);
  const note = (
    target: SavedByForm["target"],
    words: readonly string[] | null,
  ): void => {
    setSaved(({ count }) => ({ count: count + 1, target }));
    if (words !== null && !matchesSearch(search, words)) setSearch("");
  };
  return {
    count: saved.count,
    connector: savedIn(listings, saved.target)?.key ?? null,
    note,
  };
}

/** What the page says of a connector that was saved but not switched on. */
function stillOffIssue(
  switchedOn: McpServerEnableOutcome,
  lines: { readonly refused: string; readonly unknown: string },
): ConfigurationWriteIssue {
  return switchedOn === "refused" || switchedOn === "unknown"
    ? { kind: "refused", line: lines[switchedOn] }
    : null;
}

/** A connector's form, or only its key where that is all its service still needs. */
function EditingDialog(props: {
  readonly editing: ExistingTokenConnector;
  readonly fence: GuardedConnectorFence | "pending" | null;
  readonly onFormSaved: (
    serverId: string,
    name: string,
    address: string,
  ) => void;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
  readonly onClose: () => void;
}): ReactNode {
  const { onIssue } = props;
  const { server, enableAfterSave, failed, opener } = props.editing;
  const dialog = {
    notice: failed?.line ?? null,
    returnFocusTo: opener,
    fence: props.fence,
    onClose: props.onClose,
  };
  if (!enableAfterSave || server.url === null)
    return (
      <EditConnectorDialog
        {...dialog}
        server={server}
        onSaved={(switchedOn, name, _id, address) => {
          props.onFormSaved(server.serverId, name, address);
          onIssue(
            stillOffIssue(switchedOn, {
              refused: `Saved. ${name} is off. Try turning it on again.`,
              unknown: `Saved. Couldn't confirm whether ${name} is on. Refresh and check.`,
            }),
          );
        }}
      />
    );
  const service = connectorDisplayName(server);
  return (
    <ConnectorKeyDialog
      {...dialog}
      service={service}
      name={server.name}
      url={server.url}
      server={server}
      onSaved={(switchedOn) =>
        onIssue(
          stillOffIssue(switchedOn, {
            refused: `Token saved. ${service} is off. Check its token and try turning it on again.`,
            unknown: `Token saved. Couldn't confirm whether ${service} is on. Refresh and check.`,
          }),
        )
      }
    />
  );
}

function ConnectorWriteDialogs(props: {
  readonly disconnect: ServiceDisconnect | null;
  readonly teams: TeamsListing | null;
  readonly usage: ConnectorUsageRead;
  readonly onCloseDisconnect: () => void;
  readonly adding: CustomConnector | null;
  /** The services the form offers in place of a custom connector. */
  readonly offered: readonly string[];
  readonly onConnect: (target: ConnectorFormTarget) => void;
  readonly onAdded: (
    switchedOn: McpServerEnableOutcome,
    name: string,
    serverId: string,
    address: string,
  ) => void;
  readonly onEdited: (serverId: string, name: string, address: string) => void;
  readonly onCloseAdding: () => void;
  readonly fallback: NewTokenConnector | null;
  readonly combined: RenderedConnectorRows;
  readonly listed: readonly ConfigurationConnectorServer[];
  readonly onTokenSaved: () => void;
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
  return (
    <>
      {props.adding !== null ? (
        <AddConnectorDialog
          setupCloud={props.adding.trip?.cloud}
          text={props.adding.text}
          services={props.offered}
          returnFocusTo={props.adding.activation}
          notice={null}
          fence={null}
          onConnect={props.onConnect}
          onSaved={props.onAdded}
          onClose={props.onCloseAdding}
        />
      ) : null}
      {props.fallback !== null ? (
        <ConnectorKeyDialog
          setupCloud={props.fallback.trip?.cloud}
          service={props.fallback.entry.name}
          name={props.fallback.name}
          url={props.fallback.entry.url}
          server={null}
          returnFocusTo={props.fallback.opener}
          notice={props.fallback.failed?.line ?? null}
          fence={renderedAbsenceFence(props.combined, props.fallback.entry.id)}
          onSaved={props.onTokenSaved}
          onClose={props.onCloseFallback}
        />
      ) : null}
      {editing !== null ? (
        <EditingDialog
          editing={editing}
          fence={renderedToolsFence(
            props.combined,
            editing.server,
            props.listed,
          )}
          onFormSaved={props.onEdited}
          onIssue={props.onIssue}
          onClose={props.onCloseEditing}
        />
      ) : null}
      {disconnect !== null ? (
        <DisconnectServiceDialog
          disconnect={disconnect}
          teams={props.teams}
          usage={props.usage}
          onClose={props.onCloseDisconnect}
        />
      ) : null}
    </>
  );
}

/** A signed-out companion keeps its revision for the write, but has
 * no separate row or pasted credential to warn about. */
function toolsListDisagrees(
  service: EnvironmentConnectorSummary,
  server: ConfigurationConnectorServer | undefined,
): boolean {
  if (service.actionSnapshot.tools === null) return false;
  return "toolsServerHidden" in service && service.toolsServerHidden
    ? server !== undefined
    : server === undefined;
}

/** The open question. Only a press asks: one that closed under the person stays closed. */
function useServiceDisconnect(
  answerable: boolean,
  listings: readonly ConnectorListing[],
) {
  const [disconnect, setDisconnect] = useState<ServiceDisconnect | null>(null);
  // Reads that agree again must not bring back a question they took away.
  if (
    disconnect !== null &&
    (!answerable || rowUnsure(listings, disconnect.ends))
  )
    setDisconnect(null);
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

/** The server whose token someone pasted: no sign-in brings that one back. */
function pastedServer(
  server: ConfigurationConnectorServer | undefined,
): ConfigurationConnectorServer | null {
  if (server === undefined) return null;
  return server.authType !== "OAUTH" || server.ownCredential ? server : null;
}

/** Whether one call ends every part of a service, bots and tools. */
function endsAsOne(
  service: EnvironmentConnectorSummary,
  ownTeams: TeamsRowConnection | null,
): boolean {
  if (hasBotsInJira(service)) return true;
  const managedWithoutTools =
    ownTeams === null &&
    isManagedElsewhere(service.events) &&
    service.tools === null;
  return !managedWithoutTools && service.events !== null;
}

/**
 * The bots to list under a Disconnect question. None for Slack, whose row
 * names them in `reach`, or Teams' own apps, whose question names them itself:
 * without names, not all are known.
 */
function listedStopping(
  service: EnvironmentConnectorSummary,
  catalogueId: string,
  ownTeams: TeamsRowConnection | null,
  usage: ConnectorUsageRead,
): readonly ConnectorUsageBot[] | null {
  return catalogueId === "slack" || ownTeams?.state === "connected"
    ? null
    : botsStopping(service, usage);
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
  readonly teams: TeamsListing | null;
  readonly usage: ConnectorUsageRead;
  readonly onClose: () => void;
}): ReactNode {
  const { disconnect } = props;
  const personal = useConfigurationIsPersonal();
  const name = useConfigurationName();
  const confirm = (): void => {
    props.onClose();
    disconnect.send();
  };
  if (disconnect.jira !== null)
    return (
      <DisconnectJiraDialog
        {...disconnect.jira}
        usage={props.usage}
        name={disconnect.name}
        bots={disconnect.bots}
        opener={disconnect.opener}
        onClose={props.onClose}
        onConfirm={confirm}
      />
    );
  if (disconnect.server !== null)
    return (
      <RemoveServerDialog
        server={disconnect.server}
        displayName={disconnect.name}
        disconnects
        linear={disconnect.linear}
        bots={disconnect.bots}
        effect={disconnect.reach}
        pending={false}
        returnFocusTo={disconnect.opener}
        onOpenChange={props.onClose}
        onConfirm={confirm}
      />
    );
  const { bots } = disconnect;
  // Linear's question says its bots' names in its own line.
  const linear = disconnect.linear
    ? linearDisconnectQuestion(personal ? null : name, bots)
    : null;
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={props.onClose}
      title={linear?.title ?? disconnectTitle(disconnect.name)}
      description={
        linear?.reach ??
        disconnect.reach ??
        teamsDisconnectReach(
          ownTeamsConnection(props.teams, disconnect.ends.catalogueId),
          teamsBots(props.usage),
          disconnectReach(
            { personal, name },
            disconnect.name,
            disconnect.ends.catalogueId,
            bots?.length ?? null,
          ),
        )
      }
      cascadeSummary={null}
      actionLabel="Disconnect"
      isPending={false}
      blockedReason={null}
      returnFocusTo={disconnect.opener}
      onConfirm={confirm}
    >
      {linear === null && bots?.length ? <StoppingBots bots={bots} /> : null}
    </ConfirmDestructiveDialog>
  );
}

/** A failed attempt that began under the entry's own id, not its service's. */
function dismissFailedEntryAttempt(
  environmentId: string,
  serverId: string | undefined,
): void {
  if (serverId === undefined) return;
  const attempt = returnView(connectorKey(environmentId, null, serverId));
  if (attempt !== null) dismissFailedReturn(attempt);
}

function resolveConnectorUsageEnvironmentId(
  visit: ConnectorVisit | undefined,
  servicesSucceeded: boolean,
  environmentId: string | null,
): string | null {
  if (visit !== undefined || !servicesSucceeded) return null;
  return environmentId;
}

function teamsEnvironmentId(
  visit: ConnectorVisit | undefined,
  environmentId: string | null,
): string | null {
  return visit === undefined || visit.catalogueId === "teams"
    ? environmentId
    : null;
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
  const query = useConfigurationMcpServersQuery(false);
  const { providers, known: reachProviders } = useMcpProviders();
  const canEdit = useCanEditConfiguration();
  const personal = useConfigurationIsPersonal();
  const name = useConfigurationName();
  const environmentId = useConfigurationEnvironmentId();
  const cloudSource = useEnvironmentCloud();
  const scope = use(ConnectorScope);
  const connectFromSettings = useSettingsConnect();
  // Captured in the render the rows below are built from, so every stamp this
  // page sends travels with the answer it was read from.
  const renderedRead = useRenderedConnectorServicesRead(services.answer);
  const pageCurrent = useCallback(
    (): boolean => viewAlive.current && serviceViewAllowed(),
    [serviceViewAllowed],
  );
  const [adding, setAdding] = useState<CustomConnector | null>(null);
  const [fallback, setFallback] = useState<NewTokenConnector | null>(null);
  const [editingToken, setEditingToken] =
    useState<ExistingTokenConnector | null>(null);
  const disconnectSlot = useServerDisconnect();
  const [jiraAsked, setJiraAsked] = useState<JiraBotAsked | null>(null);
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => subscribeConnectorReveal(() => setSearch("")), []);
  const [issue, setIssue] = useState<
    (ConfigurationWriteIssue & { readonly toolsServerId?: string }) | null
  >(null);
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
  const cancelApproval = useCancelConnectorApproval();
  const openLink = useOpenLink();
  const [findingCreatedServer, setFindingCreatedServer] = useState(false);
  const { writing, addingKey } = changingConnectors(action, disconnectSlot.key);
  const actionsHeld = writing || findingCreatedServer;
  const openedAddToTeam = useConnectorServiceRereads(
    environmentId,
    services,
    visit !== undefined,
  );
  const teamsRead = useTeamsListing({
    environmentId: teamsEnvironmentId(visit, environmentId),
    canEdit,
    refetchServices: refetchConnectorServices,
    onIssue: setIssue,
  });
  const teams = teamsRead.listing;
  const latestPress = useRef(0);
  const [gateFailure, setGateFailure] = useState<GateFailure | null>(null);
  const gateTarget = gateFailure ?? NO_GATE_TARGET;
  const failedRow = useConnectorReturn(
    gateTarget.environmentId,
    gateTarget.catalogueId,
    gateTarget.serverId,
  );
  const serverListReading = useServerListReading(
    environmentId,
    jiraAsked !== null,
  );
  const { settledSequence, refusal } = connectorGateRead({
    services,
    serverListSuccess: query.isSuccess,
    serverListReading,
    environmentId,
    gateFailure,
    failedRow,
    connectRefusal,
    environmentName: useKnownConfigurationName(),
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
  const {
    others: usage,
    github: githubUsage,
    refused,
  } = useConnectorPageUsage(usageEnvId, services.isAwaited);
  const slack = useSlackServiceQuery(usageEnvId);
  const [justConnected, setJustConnected] = useState<GithubChoice | null>(null);
  const gitlabAccountsIn = useGitlabAccountsIn(usageEnvId);
  const disconnectEffect = (
    catalogueId: string,
    bots: readonly ConnectorUsageBot[] | null,
  ): string | null => {
    if (catalogueId !== "gitlab") return null;
    const count = bots?.length ?? null;
    const stops = disconnectReach(
      { personal, name },
      "GitLab",
      catalogueId,
      count,
    );
    const stays = gitlabAccountsStay(count, gitlabAccountsIn());
    return stays === null ? stops : `${stops} ${stays}`;
  };
  const github = useGithubConnect(
    services,
    canEdit,
    "settings",
    setJustConnected,
  );
  const listed = useServersDuringWrite(query);
  const {
    rows,
    genericServers,
    githubServers,
    listings: allListings,
  } = connectorPageListings(
    environmentId,
    services,
    listed,
    disconnectSlot.service,
  );
  const members = firstByHostId(overrideHosts);
  const differences = connectorDifferencesByServer(
    overrideSummary.data,
    members,
  );
  const combined: RenderedConnectorRows = {
    rows,
    read: renderedRead,
  };
  const rowPage: ConnectorRowPage = {
    canEdit,
    held: actionsHeld,
    githubUsage,
    providers,
    overrideHosts: members,
    differences,
    onIssue: setIssue,
  };
  const githubListing: GithubListing = {
    connection: github,
    ...githubServers,
    justConnected,
    onLit: () => setJustConnected(null),
  };
  const { combinedUnavailable, servicesNotice } = connectorServicesReadState(
    environmentId,
    services,
    name,
  );
  const listedTeams = teamsForList(allListings, teamsRead);
  const { listings, ...jiraBots } = useJiraBotsWaiting(
    ownAppsListings(allListings, teamsRead.connection),
    { environmentId, canEdit, windowOpen: jiraAsked !== null },
  );
  const firstBotPicker = useFirstBotPicker({
    environmentId: usageEnvId,
    canEdit,
    listings,
    usage,
  });
  const savedRow = useSavedRow(listings, search, setSearch);
  useFollowedJiraRow(
    listings,
    { open: jiraAsked !== null, settling: jiraBots.settling },
    (key) => savedRow.note({ key }, null),
  );
  const { disconnect, setDisconnect } = useServiceDisconnect(
    canEdit &&
      query.isSuccess &&
      !isServiceGateClosed(environmentId, viewAllowed, services),
    listings,
  );
  const askedJiraBot = {
    asked: jiraAsked,
    canEdit,
    viewAllowed,
    accessRefused: services.accessRefused,
    environmentId,
    listings,
    listingsSettled: settledSequence !== undefined,
    onClose: () => setJiraAsked(null),
  };
  if (
    query.isPending ||
    query.isError ||
    isServiceGateClosed(environmentId, viewAllowed, services)
  ) {
    const gate = connectorServicesGate({
      github:
        visit === undefined
          ? {
              row: (
                <ConnectorList settled saved={null}>
                  <GithubMessage message={github.message} />
                  <GithubAlone page={rowPage} github={githubListing} />
                </ConnectorList>
              ),
              windows: <GithubConnectWindows connection={github} />,
            }
          : null,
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
    // In the same place as below: an open window outlives a failed reread.
    return (
      <>
        {gate}
        <AskedJiraBot {...askedJiraBot} onConnectTools={null} />
      </>
    );
  }
  const dialogs = visibleConnectorDialogs(
    fallback,
    editingToken,
    combinedUnavailable,
    genericServers,
  );
  const editCreatedToken = (
    serverId: string,
    origin: EnvironmentCloud,
    pressId: number,
    refused: Pick<ExistingTokenConnector, "opener"> & {
      readonly failed: ReturnView;
    },
  ): void => {
    // The editor still belongs to this press until the newly created row is read.
    const current = () =>
      latestPress.current === pressId &&
      pageCurrent() &&
      origin.onOriginSignIn() &&
      returnView(refused.failed.key) === refused.failed;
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
          ...refused,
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
    // A service that takes no sign-in can be added before its attempt is ever
    // drawn, and its row must be in sight all the same.
    savedRow.note(null, null);
    if (scope && next.kind === "create") {
      void scope
        .prepare(next.entry.id, renderedRead?.cloud ?? null)
        .then(async (trip) => {
          if (!trip || !pageCurrent()) return;
          const result = await action.mutateAsync({
            ...next,
            setupCloud: trip.cloud,
          });
          if (result.sent && result.reason === null) await scope.finish(trip);
          await refetchConnectorServices();
        })
        .catch(() => setIssue({ kind: "refused", line: CONNECT_FAILED }));
      return;
    }
    action.mutate(next, { onSuccess: () => void refetchConnectorServices() });
  };
  const begin = (
    target: Exclude<ConnectorPress["target"], { kind: "github" | "teams" }>,
    label: string,
    entry: ConnectorCatalogueEntry | undefined,
    /** "form": the open form says how it ended, and no other opens on it. */
    opener: HTMLElement | "form" | null,
  ): void => {
    if (environmentId === null || !pageCurrent()) return;
    const pressId = startPress();
    const origin = renderedRead?.cloud ?? cloudSource?.() ?? null;
    if (!origin || (target.kind === "service" && !renderedRead)) {
      setIssue({ kind: "refused", line: CONNECT_FAILED });
      return;
    }
    if (target.kind === "service") {
      const { catalogueId, tools } = target.row;
      dismissFailedEntryAttempt(
        environmentId,
        tools?.serverId ??
          listings.find((listing) => listing.key === catalogueId)?.folded
            ?.serverId,
      );
    }
    setIssue(null);
    let reserved: ConnectorTrip | undefined;
    void connectFromSettings(
      {
        onPrepared: (trip) => {
          reserved = trip;
        },
        environmentId,
        cloud: origin,
        read: target.kind === "service" ? renderedRead : null,
        target,
        name: label,
        needsBots: visit !== undefined,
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
            opener === "form" ||
            (code !== "oauth_client_unconfigured" &&
              code !== "connector_credential_conflict")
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
              opener,
            });
          } else if (createdId) {
            editCreatedToken(createdId, origin, pressId, { failed, opener });
          } else if (entry) {
            setFallback({
              trip: reserved,
              entry,
              name: availableConnectorName(
                entry.id,
                query.data.map((item) => item.name),
              ),
              failed,
              opener,
            });
          }
        },
      },
      tripForForm(opener, adding),
    );
  };
  /**
   * Every connected part of a service: the atomic action, or the guarded
   * tools row. Either asks first, and sends the row as it stood at the press.
   */
  const disconnectService = (
    service: EnvironmentConnectorSummary,
    environmentId: string,
    opener: HTMLElement | null,
    reach: string | null,
  ): void => {
    const catalogueId = ownedCatalogueId(service.catalogueId);
    // The press came from the server's own row only where the read names it
    // as the service's tools and it isn't folded into the service's row.
    const withOwnRow = (
      entry: ConfigurationConnectorServer | undefined,
    ): ConfigurationConnectorServer | undefined =>
      service.tools?.serverId === entry?.serverId &&
      listings.some(({ server }) => server === entry)
        ? entry
        : undefined;
    const ownTeams = ownTeamsConnection(teams, catalogueId);
    if (catalogueId !== null && endsAsOne(service, ownTeams)) {
      const toolsId = service.actionSnapshot.tools?.serverId;
      const server = query.data.find((item) => item.serverId === toolsId);
      if (toolsListDisagrees(service, server)) {
        startPress();
        // Its credential is unknown, so what the question says is too.
        setIssue({ kind: "refused", line: DISCONNECT_FAILED });
        // Either read may be the older one.
        void query.refetch();
        void refetchConnectorServices();
        return;
      }
      const send = (): void => {
        const press = disconnectSlot.take(toolsId ?? null, service);
        if (press === null) return;
        startPress();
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
          .then(press.release, () => {
            press.failed();
            setIssue({ kind: "refused", line: DISCONNECT_FAILED });
          });
      };
      const bots =
        reach === null
          ? listedStopping(service, catalogueId, ownTeams, usage)
          : null;
      setDisconnect({
        ends: { catalogueId, serverId: toolsId ?? null },
        server: pastedServer(server),
        name: disconnectName(catalogueId, withOwnRow(server)),
        linear: endsOwnLinear(catalogueId, withOwnRow(server)),
        jira: hasBotsInJira(service) ? { service, environmentId } : null,
        bots,
        reach: reach ?? disconnectEffect(catalogueId, bots),
        opener,
        send,
      });
      return;
    }
    const toolsServerId = service.tools?.serverId ?? null;
    if (toolsServerId === null) return;
    const tools = query.data.find((item) => item.serverId === toolsServerId);
    setDisconnect({
      ends: { catalogueId: service.catalogueId, serverId: toolsServerId },
      server: null,
      name: disconnectName(service.catalogueId, withOwnRow(tools)),
      linear: endsOwnLinear(service.catalogueId, withOwnRow(tools)),
      jira: null,
      bots: null,
      reach,
      opener,
      send: () => {
        const press = disconnectSlot.take(toolsServerId, service);
        if (press === null) return;
        setIssue(null);
        startPress();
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
          .then(press.release, press.failed);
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
      disconnectService(service, environmentId, opener, null);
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
      opener,
    );
  };
  const reconnectService = (
    service: EnvironmentConnectorSummary,
    opener: HTMLElement | null,
  ): void => {
    if (environmentId === null || service.catalogueId === "github") return;
    const kind = targetConnectStep(service, true)?.kind ?? "unavailable";
    if (kind === "done" || kind === "unavailable") return;
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === service.catalogueId,
    );
    begin(
      { kind: "service", row: service, reconnect: true },
      connectorCatalogueName(service.catalogueId) ??
        entry?.name ??
        service.catalogueId,
      entry,
      opener,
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
        setEditingToken({
          server,
          enableAfterSave: true,
          failed: null,
          opener,
        });
        return;
      }
      runService(service, entry, opener);
      return;
    }
    if (environmentId === null) return;
    if (!model.connected && catalogueEntry(server.url)?.id === "square") {
      startPress();
      setEditingToken({
        server,
        enableAfterSave: true,
        failed: null,
        opener,
      });
      return;
    }
    if (model.connected) {
      setDisconnect({
        ends: { catalogueId: null, serverId: server.serverId },
        server: null,
        name: connectorDisplayName(server),
        linear: false,
        jira: null,
        bots: null,
        reach: null,
        opener,
        send: () => {
          const press = disconnectSlot.take(
            server.serverId,
            serverListingKey(server.serverId),
          );
          if (press === null) return;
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
            .then(press.release, press.failed);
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
      opener,
    );
  };
  const pressConnector = (
    { key, server, service, model }: ConnectorListing,
    opener: HTMLElement,
  ): void => {
    if (key === "teams" && teams !== null) {
      setIssue(null);
      startPress();
      teams.connect.start("full");
      return;
    }
    if (server !== undefined && model !== null) {
      pressListedConnector(server, model, opener);
      return;
    }
    if (service === undefined) return;
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === service.catalogueId,
    );
    if (entry?.id !== "square") {
      runService(service, entry, opener);
      return;
    }
    startPress();
    const openKey = (trip: ConnectorTrip | undefined) =>
      setFallback({
        entry,
        trip,
        name: availableConnectorName(
          entry.id,
          query.data.map((item) => item.name),
        ),
        failed: null,
        opener,
      });
    if (scope) {
      void scope.prepare(entry.id, renderedRead?.cloud ?? null).then((trip) => {
        if (trip && pageCurrent()) openKey(trip);
      });
    } else openKey(undefined);
  };
  const onAddCustom = canEdit
    ? (text: string, activation: OverlayActivation): void => {
        startPress();
        if (scope) {
          void scope.openCustom().then((trip) => {
            if (trip && pageCurrent()) setAdding({ text, activation, trip });
          });
        } else setAdding({ text, activation });
      }
    : null;
  const connectFromForm = (target: ConnectorFormTarget): void => {
    // Its row must be in sight, whatever was searched for.
    setSearch("");
    if (target.kind === "custom") {
      const { serverId, updatedAt, name: label } = target;
      begin({ kind: "custom", serverId, updatedAt }, label, undefined, "form");
      return;
    }
    if (target.catalogueId === "github") {
      github.connect();
      return;
    }
    const listing = listings.find(({ key }) => key === target.catalogueId);
    if (listing !== undefined && adding !== null)
      pressConnector(listing, adding.activation.opener);
  };
  const writeDialogs = (
    <ConnectorWriteDialogs
      disconnect={disconnect}
      teams={teams}
      usage={usage}
      onCloseDisconnect={() => setDisconnect(null)}
      adding={adding}
      offered={offeredServices(listings, github, githubServers.legacy.length)}
      onConnect={connectFromForm}
      onAdded={(switchedOn, name, serverId, address) => {
        if (adding?.trip) void scope?.finish(adding.trip);
        setIssue(
          stillOffIssue(switchedOn, {
            refused: `Saved. ${name} is off. Try turning it on again.`,
            unknown: `Saved. Couldn't confirm whether ${name} is on. Refresh and check.`,
          }),
        );
        savedRow.note({ serverId, name }, [name, address]);
      }}
      onEdited={(serverId, name, address) =>
        savedRow.note({ serverId, name }, [name, address])
      }
      onCloseAdding={() => {
        if (adding?.trip) scope?.clearChoice();
        setAdding(null);
      }}
      fallback={dialogs.fallback}
      combined={combined}
      listed={query.data}
      onTokenSaved={() => {
        if (fallback?.trip) void scope?.finish(fallback.trip);
        setIssue(null);
        savedRow.note(
          fallback === null ? null : { key: fallback.entry.id },
          null,
        );
      }}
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
      <McpPage headerControls={null}>
        {connectFeedback}
        <ConfigurationWriteFeedback issue={issue} />
        {servicesNotice}
        <VisitTarget
          visit={visit}
          standing={<TeamsVisitStanding teams={teams} />}
          name={name}
          environmentId={environmentId}
          services={services}
          rows={combined.rows.filter(
            ({ catalogueId }) =>
              connectorOffered(catalogueId) ||
              listings.some((listing) => listing.catalogueId === catalogueId),
          )}
          listed={genericServers}
          canEdit={canEdit}
          pending={actionsHeld}
          listReading={query.isFetching}
          onRetry={() => {
            void query.refetch();
            void refetchConnectorServices();
          }}
          pageCurrent={pageCurrent}
          runService={runService}
          onAddToTeam={openedAddToTeam}
          pressListedConnector={pressListedConnector}
        />
        {writeDialogs}
      </McpPage>
    );
  }
  const settings = {
    ...rowPage,
    usage,
    usageRefused: refused,
    pageCurrent,
    onToolIssue: (serverId: string, next: ConfigurationWriteIssue) => {
      // Saves on different connectors can settle in the same render.
      setIssue((current) => {
        if (next !== null) return { ...next, toolsServerId: serverId };
        return current?.toolsServerId === serverId ? null : current;
      });
    },
    environmentId,
    rows: combined,
    reachProviders,
    slack,
    firstBotPicker,
    disconnectingKey: disconnectSlot.key,
    onPress: pressConnector,
    onReconnect: reconnectService,
    onDisconnect: (
      service: EnvironmentConnectorSummary,
      opener: HTMLElement,
      reach: string | null,
    ): void => {
      if (environmentId !== null)
        disconnectService(service, environmentId, opener, reach);
    },
    onCancelApproval: (
      catalogueId: string,
      { cancel }: ConnectorApprovalWait,
    ): void => {
      if (environmentId === null) return;
      const press = disconnectSlot.take(null, catalogueId);
      if (press === null) return;
      startPress();
      void cancelApproval
        .mutateAsync({ environmentId, catalogueId, cancel })
        .then(() => setIssue(null))
        .catch(() =>
          setIssue({ kind: "refused", line: CANCEL_APPROVAL_FAILED }),
        )
        .finally(press.release);
    },
    onEdit: (
      server: ConfigurationConnectorServer,
      opener: HTMLElement,
    ): void => {
      startPress();
      setEditingToken({
        server,
        enableAfterSave: false,
        failed: null,
        opener,
      });
    },
    onAddToTeam: openedAddToTeam,
    onAddJiraBot: (
      { key }: ConnectorListing,
      opener: HTMLElement,
      goesOnWith: JiraAppBot | null,
    ): void => setJiraAsked({ key, opener, goesOnWith }),
    teams,
  };
  return (
    <>
      <McpPage
        headerControls={
          <>
            <SetupPicker />
            <ConnectorListControls
              searchRef={searchRef}
              search={search}
              onSearch={setSearch}
              onAddCustom={onAddCustom}
            />
            {environmentId !== null ? (
              <FunnyMessagesRow
                key={environmentId}
                environmentId={environmentId}
              />
            ) : null}
          </>
        }
      >
        <ReadConnectorList
          writing={writing}
          services={services}
          saved={savedRow}
        >
          {connectFeedback}
          <ConfigurationWriteFeedback issue={issue} />
          <GithubMessage message={github.message} />
          <GithubConnectWindows connection={github} />
          <ConnectorsReadNotice
            services={servicesNotice}
            teams={listedTeams}
            name={name}
          />
          <McpToolPolling providers={reachProviders} listings={listings}>
            <EnvironmentConnectorList
              onSuggest={(suggestion) => {
                setSearch(suggestion);
                searchRef.current?.focus();
              }}
              page={settings}
              services={services}
              listings={listings}
              github={githubListing}
              addingKey={addingKey}
              offersServices={!combinedUnavailable}
              teams={listedTeams}
              jiraAwaited={jiraBots.awaited}
              saved={savedRow.count}
              search={search}
              onSearch={setSearch}
              onAddCustom={onAddCustom}
            />
          </McpToolPolling>
          {writeDialogs}
        </ReadConnectorList>
      </McpPage>
      <AskedJiraBot {...askedJiraBot} onConnectTools={pressConnector} />
    </>
  );
}

/** The list once its servers are read, settled while nothing is on its way. */
function ReadConnectorList(props: {
  readonly writing: boolean;
  readonly services: Pick<ConnectorServicesResult, "fetchStatus">;
  readonly saved: {
    readonly count: number;
    readonly connector: string | null;
  };
  readonly children: ReactNode;
}): ReactNode {
  const readingServers = useConfigurationMcpServersReading();
  return (
    <ConnectorList
      settled={
        !props.writing &&
        props.services.fetchStatus === "idle" &&
        !readingServers
      }
      saved={props.saved}
    >
      {props.children}
    </ConnectorList>
  );
}

/** What became of the last GitHub write, where no row of its own says it. */
function GithubMessage(props: { readonly message: string | null }): ReactNode {
  return props.message === null ? null : (
    <p role="status" className="text-ui-sm text-muted-foreground">
      {props.message}
    </p>
  );
}

/** Check the original list, before an unread Teams connection hides its row. */
function teamsForList(
  listings: readonly ConnectorListing[],
  read: TeamsListingRead,
) {
  return listings.some(({ key }) => key === "teams") ? read : null;
}

/** One notice, whichever of the page's reads failed. */
function ConnectorsReadNotice(props: {
  readonly services: ReactNode;
  readonly teams: TeamsListingRead | null;
  readonly name: string;
}): ReactNode {
  const { services, teams, name } = props;
  if (services !== null || !teams?.failed) return services;
  return (
    <TeamReadFailed
      message={connectorsReadFailed(name)}
      onRetry={teams.retry}
    />
  );
}

function connectorServicesReadState(
  environmentId: string | null,
  services: ConnectorServicesResult,
  name: string,
) {
  if (environmentId === null || services.data !== undefined) {
    return { combinedUnavailable: false, servicesNotice: null };
  }
  const servicesNotice = (
    <TeamReadFailed
      message={connectorsReadFailed(name)}
      onRetry={() => void services.refetch()}
    />
  );
  return { combinedUnavailable: true, servicesNotice };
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
    !services.isAwaited &&
    services.answer !== null &&
    services.answer.sequence !== arrival.sequence &&
    services.isViewAllowed()
  );
}

function VisitTarget(props: {
  readonly visit: ConnectorVisit;
  /** What the service waits for, while no browser trip is open. */
  readonly standing: ReactNode;
  readonly name: string;
  readonly environmentId: string | null;
  readonly services: ConnectorServicesResult;
  readonly rows: readonly EnvironmentConnectorSummary[];
  readonly listed: readonly ConfigurationConnectorServer[];
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly listReading: boolean;
  readonly onRetry: () => void;
  readonly pageCurrent: () => boolean;
  readonly runService: (
    service: EnvironmentConnectorSummary,
    entry: ConnectorCatalogueEntry | undefined,
    opener: HTMLElement | null,
  ) => void;
  readonly onAddToTeam: () => void;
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
  const settled = ready && !props.listReading;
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
      standing={props.standing}
      name={props.name}
      service={service}
      ready={ready}
      settled={settled}
      disabled={!props.canEdit || unavailable}
      pending={props.pending}
      onRetry={props.onRetry}
      onAddToTeam={props.onAddToTeam}
      onPress={() => {
        if (
          service === undefined ||
          !props.pageCurrent() ||
          unifiedConnectStep(service).kind === "done"
        )
          return;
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
  readonly pending: boolean;
  readonly disabled: boolean;
}) {
  const { connection, service, ready, pending, disabled } = input;
  const complete =
    !connection &&
    ready &&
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

/** A focused Connect visit must never run the row's Disconnect action. */
function ConnectorVisitStep(props: {
  readonly visit: ConnectorVisit;
  readonly standing: ReactNode;
  readonly name: string;
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly ready: boolean;
  /** Ready, and the list of servers `disabled` also reads isn't on its way. */
  readonly settled: boolean;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onPress: () => void;
  readonly onRetry: () => void;
  readonly onAddToTeam: () => void;
}): ReactNode {
  const { visit, ready, settled, service, pending } = props;
  const connection = useConnectorReturn(
    visit.environmentId,
    visit.catalogueId,
    null,
  );
  const state = connectorVisitState({
    connection,
    service,
    ready,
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
  const awaitingApproval = service?.events?.status === "awaiting_approval";
  const press = () => {
    if (held.current) return;
    held.current = true;
    props.onPress();
  };
  // The person already pressed the service, so its page opens without another
  // press. Whatever stops that first start leaves the rest to the button.
  const startVisit = useEffectEvent(() => {
    if (!visit.claimStart()) return;
    if (state.active || state.continueDisabled) return;
    // An approval that is given is taken up by the service's own page.
    const approved = connectorApprovalWait(service)?.phase === "approved";
    if (awaitingApproval && !approved) return;
    press();
  });
  useEffect(() => {
    if (settled) startVisit();
  }, [settled]);
  // Connect stays beside it: a lapsed Microsoft sign-in reads the same as no
  // team yet, and only Connect repairs that.
  const addToTeam =
    awaitingApproval && "teamsAddUrl" in service
      ? service.teamsAddUrl
      : undefined;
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
      {connection === null ? (
        props.standing
      ) : (
        <VisitAttempt view={connection} catalogueId={visit.catalogueId} />
      )}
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
          {addToTeam === undefined ? null : (
            <AddToTeamButton
              url={addToTeam}
              disabled={state.continueDisabled}
              size="sm"
              variant="default"
              className={undefined}
              onOpen={props.onAddToTeam}
            />
          )}
          <VisitWaysOn
            view={connection}
            catalogueId={visit.catalogueId}
            disabled={state.continueDisabled}
            buttonRef={button}
          >
            <Button
              type="button"
              size="sm"
              variant={addToTeam === undefined ? "default" : "outline"}
              ref={button}
              disabled={state.continueDisabled}
              onClick={press}
            >
              Continue in browser{pending ? <MutedAgentSpinner /> : null}
            </Button>
          </VisitWaysOn>
        </div>
      ) : null}
    </div>
  );
}

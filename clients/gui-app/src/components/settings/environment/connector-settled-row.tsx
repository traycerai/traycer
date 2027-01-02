import { ScopedInstallation } from "./scoped-connector-context";
import { use, useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  CONNECTOR_LIST_COPY as COPY,
  connectorAddress,
  connectorComputersOff,
  connectorShortName,
  type ConnectorFailureLine,
} from "@traycer/protocol/environment/connector-list";
import type { LinearNeed } from "@traycer/protocol/environment/linear-standing";
import { JIRA_APP_COPY } from "@traycer/protocol/environment/connector-jira-app";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type { SlackServiceResponse } from "@traycer/protocol/environment/slack-service";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import type { JiraAppBot } from "@/hooks/bot-connectors/use-jira-app-bots-query";
import type { GuardedConnectorFence } from "@/hooks/environment/team/use-mcp-servers";
import { useGitlabLinkQuery } from "@/hooks/environment/use-gitlab-link";
import { useOpenLink } from "@/lib/links/open-link";
import { AddToTeamButton } from "./add-to-team-button";
import type { ConfigurationWriteIssue } from "./configuration-write-issue";
import { useConfigurationIsPersonal } from "./configuration-source";
import {
  connectorApprovalEnded,
  needsSentryFileApproval,
  connectorWebhookStopped,
  type ConnectorApprovalWait,
} from "./connector-approval";
import { useAddedBot, type AddingBots } from "./connector-added-bot";
import {
  CopyMessageButton,
  FailureActions,
  FailureNote,
} from "./connector-attempt";
import {
  AddConnectorBotButton,
  ConnectorBotList,
  ConnectorBotsButton,
} from "./connector-bots";
import {
  awaitsBots,
  botsStopping,
  canToggleConnector,
  disconnectRemovesServer,
  endsAdminWait,
  endsOwnLinear,
  linearStandingLine,
  showsNoBots,
  listedBots,
  listingWithEnabled,
  serverActionOffered,
  serverWithEnabled,
  slackStanding,
  takesBots,
  type ConnectorBots,
  type ConnectorListing,
  type RenderedConnectorRows,
  type SlackStanding,
} from "./connector-list-model";
import {
  ConnectorLine,
  ConnectorMenu,
  ConnectorRowHead,
  ConnectorRowPanel,
  ConnectorStatus,
  type ConnectorMenuItem,
  type ConnectorTone,
} from "./connector-list-row";
import { connectorShownAccount, jiraBotsOf } from "./connector-selection";
import { useProvidersAskedAgain } from "@/hooks/providers/use-providers-mcp-discover-mutation";
import {
  reachedServer,
  serverReach,
  type ServerReach,
  type ToolListQuery,
} from "./connector-reach";
import { McpToolReads } from "./connector-tool-reads";
import { useConnectorFailurePrefix } from "./use-connector-failure-prefix";
import { ConnectorToolsPanel } from "./connector-tools-panel";
import { ConnectorHostsMenu } from "./hosts-differ-menu";
import type {
  ConnectorDifference,
  EnvironmentOverrideHost,
} from "./environment-host-controls-model";
import { GitlabAddBot } from "./gitlab-add-bot";
import { GitlabProjects } from "./gitlab-projects";
import { GitlabUnlinkDialog } from "./gitlab-unlink-dialog";
import { LinearActions } from "./linear-row-actions";
import { providersUsing } from "./mcp-servers-model";
import {
  useDisconnectLabel,
  useNewBotItem,
  UNLINK_MY_ACCOUNT,
} from "./connector-row-actions";
import { RemoveServerDialog } from "./remove-server-dialog";
import { TeamViewingHostBinding } from "./team-viewing-host-binding";
import { useJiraBotsMenu } from "./use-jira-bots-menu";
import { BotsOnTheirWay } from "./bots-on-their-way";
import { useRowBots } from "./use-row-bots";
import { onlySharedTeams } from "./teams-connection-model";
import type { TeamsListing } from "./use-teams-listing";
import type { FirstBotPicker } from "./use-first-bot-picker";
import { AddBotToSlackButton } from "./slack-bot-pick";
import { focusConnectorMenu } from "./use-connector-focus";
import { connectorApprovalLine } from "./use-connector-approval";
import { useLastUsage, useRowPanel } from "./use-row-panel";
import { useSlackRowBots, type SlackRowBots } from "./use-slack-row-bots";
import { useSavingConnectorTools } from "./use-connector-tool-saves";
import { useServerRemoval, useServerSwitch } from "./use-server-writes";
import { useWebhookSwitch, type WebhookSwitch } from "./use-webhook-switch";

/** What every row of the list takes from the page. */
export interface ConnectorRowPage {
  readonly canEdit: boolean;
  /** A write of the page's own holds the rows' actions. */
  readonly held: boolean;
  readonly githubUsage: ConnectorUsageRead;
  readonly providers: readonly ProviderId[];
  readonly overrideHosts: ReadonlyMap<string, EnvironmentOverrideHost>;
  readonly differences: ReadonlyMap<string, ConnectorDifference>;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}

/** And what the rows of every connector but GitHub take. */
export interface ConnectorListPage extends ConnectorRowPage {
  readonly usage: ConnectorUsageRead;
  readonly usageRefused: boolean;
  readonly pageCurrent: () => boolean;
  readonly onToolIssue: (
    serverId: string,
    issue: ConfigurationWriteIssue,
  ) => void;
  readonly environmentId: string | null;
  readonly rows: RenderedConnectorRows;
  /** Whose word on a server's reach the rows take: none until they are read. */
  readonly reachProviders: readonly ProviderId[];
  readonly slack: SlackServiceResponse | null;
  readonly firstBotPicker: FirstBotPicker;
  /** The connector whose disconnect is on its way. */
  readonly disconnectingKey: string | null;
  /** Connects or reconnects it, or disconnects one that is connected. */
  readonly onPress: (listing: ConnectorListing, opener: HTMLElement) => void;
  readonly onDisconnect: (
    service: EnvironmentConnectorSummary,
    opener: HTMLElement,
    /** What it costs, where the row can say more than the question would. */
    reach: string | null,
  ) => void;
  /** Asks for its approval again, and never disconnects. It keeps working. */
  readonly onReconnect: (
    service: EnvironmentConnectorSummary,
    opener: HTMLElement,
  ) => void;
  /** Withdraws the request to a service's own admin. */
  readonly onCancelApproval: (
    catalogueId: string,
    wait: ConnectorApprovalWait,
  ) => void;
  readonly onEdit: (
    server: ConfigurationConnectorServer,
    opener: HTMLElement,
  ) => void;
  readonly onAddToTeam: () => void;
  /** Puts a bot in Jira. */
  readonly onAddJiraBot: (
    listing: ConnectorListing,
    opener: HTMLElement,
    /** One on its way there, whose window opens in the place of the question. */
    goesOnWith: JiraAppBot | null,
  ) => void;
  /** Bots' own apps in Teams. Null where Teams is the shared app's. */
  readonly teams: TeamsListing | null;
}

interface ListingProps {
  readonly listing: ConnectorListing;
  readonly page: ConnectorListPage;
}

/** What Linear waits for, where its row says so. */
function shownNeed({ standing, need }: ConnectorListing): LinearNeed | null {
  return standing === "connected" || standing === "unfinished" ? need : null;
}

function connectedLine(
  service: EnvironmentConnectorSummary | undefined,
  address: string | null,
): string {
  const jiraBots = jiraBotsOf(service);
  if (jiraBots !== undefined && jiraBots.count > 0)
    return service?.tools?.status === "connected"
      ? COPY.jiraAndToolsConnected(jiraBots.siteUrls)
      : COPY.jiraConnected(jiraBots.siteUrls);
  return COPY.connected(connectorShownAccount(service) ?? address);
}

interface SettledProps extends ListingProps {
  /** Who uses this one, as far as that is known. */
  readonly usage: ConnectorUsageRead;
}

interface SettledRowProps extends SettledProps {
  /** Null on every row but Slack's. */
  readonly slackBots: SlackRowBots | null;
}

interface StandingLine {
  readonly tone: ConnectorTone;
  readonly line: string;
}

/** Where a server of the person's own is; one Traycer manages shows none. */
function ownAddress({ server, managed }: ConnectorListing): string | null {
  return server === undefined || managed ? null : connectorAddress(server);
}

function stoppedLine(listing: ConnectorListing): string {
  const name = connectorShortName(listing.catalogueId, listing.name);
  return connectorWebhookStopped(listing.service) === "webhook_deleted"
    ? COPY.webhookDeleted(name)
    : COPY.webhookOff(name);
}

/** Names the account, or the computers whose bots can't answer now. */
function connectedStanding(
  listing: ConnectorListing,
  usedBy: ConnectorBots | null,
  address: string | null,
): StandingLine {
  const off =
    usedBy !== null && listing.catalogueId === "pagerduty"
      ? connectorComputersOff(listedBots(usedBy)?.bots ?? [])
      : null;
  if (off !== null) return { tone: "waiting", line: COPY.connected(off) };
  return {
    tone: "done",
    line: connectedLine(listing.service, address),
  };
}

function standingLine(
  listing: ConnectorListing,
  slack: SlackStanding,
  usedBy: ConnectorBots | null,
): StandingLine | null {
  // Slack has no workspace to name until its admins have approved.
  if (slack.request !== null)
    return connectorApprovalLine("requested", "Slack", null);
  const address = ownAddress(listing);
  switch (listing.standing) {
    case "connected":
      return connectedStanding(listing, usedBy, address);
    case "unfinished":
      return { tone: "waiting", line: COPY.unfinished };
    case "lost":
      return { tone: "failed", line: COPY.notConnected };
    case "ended":
      return {
        tone: "attention",
        line: COPY.accessEnded(
          listing.name,
          connectorShownAccount(listing.service),
        ),
      };
    case "stopped":
      return { tone: "failed", line: stoppedLine(listing) };
    case "signed-out":
      return { tone: "waiting", line: COPY.notLoggedIn(address ?? "") };
    case "off":
      return { tone: "plain", line: COPY.off(address) };
    case "plain":
    case "unsure":
      return address === null ? null : { tone: "plain", line: address };
    // An approval has a row of its own; `rowLine` says what a bot waits for.
    case "approval":
    case "bot-waits":
    case "absent":
      return null;
  }
}

/** A connector's row while nothing is being connected in it. */
export function SettledConnector(props: SettledProps): ReactNode {
  return props.listing.catalogueId === "slack" ? (
    <SettledSlack {...props} />
  ) : (
    <SettledListing {...props} slackBots={null} />
  );
}

function SettledSlack(props: SettledProps): ReactNode {
  const slackBots = useSlackRowBots(props.listing, props.page);
  return <SettledListing {...props} slackBots={slackBots} />;
}

function SettledListing(props: SettledRowProps): ReactNode {
  const { listing } = props;
  return listing.server === undefined ? (
    <SettledService {...props} />
  ) : (
    <SettledServer {...props} server={listing.server} />
  );
}

/** A service whose tools have no server of their own in the list. */
function SettledService(props: SettledRowProps): ReactNode {
  const { listing, page, slackBots } = props;
  const { service } = listing;
  const disconnectLabel = useDisconnectLabel();
  const scoped = use(ScopedInstallation);
  return (
    <SettledRow
      {...props}
      toolsServer={null}
      rowBusy={false}
      turnOn={null}
      disconnecting={page.disconnectingKey === listing.key}
      items={
        !scoped &&
        page.canEdit &&
        service !== undefined &&
        // Neither has a connection that could end.
        listing.standing !== "absent" &&
        listing.standing !== "bot-waits"
          ? [
              {
                label: disconnectLabel,
                apart: true,
                opensPanel: false,
                destructive: true,
                onSelect: (menu) =>
                  page.onDisconnect(service, menu, slackBots?.reach ?? null),
              },
            ]
          : []
      }
    />
  );
}

/** What a server's row can do with it, as the reads stand. */
function serverAbilities(
  { service, server, model, managed, standing }: ConnectorListing,
  offered: boolean,
  page: ConnectorListPage,
) {
  const editable = page.canEdit && standing !== "unsure";
  /** What Disconnect ends beside the server itself, if anything. */
  const ending = managed || model?.partly === true ? service : undefined;
  return {
    editable,
    /** The catalogue's own service can't be edited or switched off. */
    own: editable && !managed,
    disconnects:
      editable &&
      (ending !== undefined || (offered && model?.connected === true)),
    ending,
    /** Disconnect removes the server, and is the one way to do so. */
    removes:
      server !== undefined &&
      ending !== undefined &&
      disconnectRemovesServer(server, ending),
    turnsOn: editable && standing === "off",
  };
}

type MenuPress = ConnectorMenuItem["onSelect"];

function serverMenu(
  can: {
    readonly own: boolean;
    readonly disconnects: boolean;
    readonly removes: boolean;
    readonly scoped: boolean;
    readonly savingTools: boolean;
    readonly togglable: boolean;
    readonly enabled: boolean;
    readonly managed: boolean;
    readonly disconnectLabel: string;
  },
  on: {
    readonly edit: MenuPress;
    readonly toggle: MenuPress;
    readonly disconnect: MenuPress;
    readonly remove: MenuPress;
  },
): readonly ConnectorMenuItem[] {
  const item = (
    label: string,
    destructive: boolean,
    onSelect: MenuPress,
  ): ConnectorMenuItem => ({
    label,
    destructive,
    disabled: can.savingTools,
    opensPanel: false,
    onSelect,
  });
  const own = can.own
    ? [
        item(COPY.edit, false, on.edit),
        ...(can.togglable
          ? [item(can.enabled ? COPY.turnOff : COPY.turnOn, false, on.toggle)]
          : []),
      ]
    : [];
  return [
    ...own,
    ...(can.own && !can.removes && !can.scoped
      ? [item(COPY.remove, true, on.remove)]
      : []),
    ...(can.disconnects && !can.scoped
      ? [
          {
            ...item(
              can.disconnectLabel,
              can.managed || can.removes,
              on.disconnect,
            ),
            apart: true,
          },
        ]
      : []),
  ];
}

function SettledServer(
  props: SettledRowProps & { readonly server: ConfigurationConnectorServer },
): ReactNode {
  const { listing, page, server, slackBots } = props;
  const writes = {
    server,
    displayName: listing.name,
    fence: renderedFence(listing.service, page.rows),
    onIssue: page.onIssue,
  };
  const { switching, shown, toolsServer, setServerEnabled } =
    useServerSwitch(writes);
  const {
    removing,
    disconnecting: removingConnection,
    removeServer,
  } = useServerRemoval(writes);
  const savingTools = useSavingConnectorTools(toolsServer);

  const effectiveServer = serverWithEnabled(toolsServer, shown);
  const effectiveListing = listingWithEnabled(listing, effectiveServer);
  /** The question a press opened, and the "⋯" it came from. */
  const [removal, setRemoval] = useState<{
    readonly disconnects: boolean;
    readonly bots: readonly ConnectorUsageBot[] | null;
    readonly opener: HTMLElement;
  } | null>(null);
  // The question can close before the server list finishes refreshing.
  const disconnecting =
    removingConnection || page.disconnectingKey === listing.key;
  const rowBusy = switching || removing || disconnecting;
  const can = serverAbilities(
    effectiveListing,
    serverActionOffered(effectiveListing),
    page,
  );
  const scoped = use(ScopedInstallation);
  // Reads that agree again must not bring back a question they took away.
  if (removal !== null && (!can.editable || scoped)) setRemoval(null);
  const togglable = canToggleConnector(effectiveServer, page.held);
  const disconnectLabel = useDisconnectLabel();
  // Slack's bots go with its service, whatever its tools server is called.
  const ending =
    can.ending ?? (slackBots === null ? undefined : effectiveListing.service);
  const items = serverMenu(
    {
      ...can,
      scoped,
      togglable,
      savingTools,
      enabled: shown,
      managed: effectiveListing.managed,
      disconnectLabel,
    },
    {
      edit: (menu) => page.onEdit(server, menu),
      toggle: () => setServerEnabled(!shown),
      disconnect: (menu) => {
        if (can.removes)
          setRemoval({
            disconnects: true,
            bots: botsStopping(ending, page.usage),
            opener: menu,
          });
        else if (ending !== undefined)
          page.onDisconnect(ending, menu, slackBots?.reach ?? null);
        else page.onPress(listing, menu);
      },
      remove: (menu) =>
        setRemoval({ disconnects: false, bots: null, opener: menu }),
    },
  );
  return (
    <>
      <SettledRow
        {...props}
        listing={effectiveListing}
        toolsServer={toolsServer}
        rowBusy={rowBusy}
        turnOn={
          can.turnsOn
            ? {
                disabled: page.held || !togglable || rowBusy || savingTools,
                press: () => setServerEnabled(true),
              }
            : null
        }
        disconnecting={disconnecting}
        items={items}
      />
      {removal !== null ? (
        <RemoveServerDialog
          server={server}
          displayName={listing.name}
          disconnects={removal.disconnects}
          linear={
            removal.disconnects
              ? endsOwnLinear(ending?.catalogueId, server)
              : false
          }
          bots={removal.bots}
          effect={null}
          pending={removing}
          returnFocusTo={removal.opener}
          onOpenChange={() => setRemoval(null)}
          onConfirm={() =>
            removeServer(removal.disconnects, () => setRemoval(null))
          }
        />
      ) : null}
    </>
  );
}

function renderedFence(
  service: EnvironmentConnectorSummary | undefined,
  { read }: RenderedConnectorRows,
): GuardedConnectorFence | null {
  return service === undefined
    ? null
    : {
        stamp: {
          catalogueId: service.catalogueId,
          actionSnapshot: service.actionSnapshot,
        },
        read,
      };
}

interface TurnOn {
  readonly disabled: boolean;
  readonly press: () => void;
}

/** For whoever may press it while the webhook is stopped. */
function SwitchOnButton(
  props: ListingProps & {
    readonly webhook: WebhookSwitch;
    readonly held: boolean;
  },
): ReactNode {
  const { listing, page, webhook } = props;
  if (!page.canEdit || listing.standing !== "stopped") return null;
  return (
    <Button
      type="button"
      aria-label={`${COPY.switchOn} ${listing.name}`}
      disabled={props.held || webhook.switching}
      onClick={webhook.switchOn}
    >
      {COPY.switchOn}
      {webhook.switching ? <MutedAgentSpinner /> : null}
    </Button>
  );
}

/** The same short tint as a connector's that was just connected, for its new bot. */
function AddedRow(props: {
  readonly added: AddingBots["added"];
  readonly awaitsBots: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { added } = props;
  const [shown, setShown] = useState<AddingBots["added"]>(null);
  return (
    <div
      data-awaits-bots={props.awaitsBots ? "" : undefined}
      className={
        added === null || added === shown
          ? undefined
          : "connector-row-connected"
      }
      // Left on, it would play again each time the row's part is opened.
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) setShown(added);
      }}
    >
      {props.children}
    </div>
  );
}

/** Nothing in a row is pressed while the page or the row itself is written. */
function rowHeld(page: ConnectorListPage, rowBusy: boolean): boolean {
  return page.held || rowBusy;
}

/** Someone who may only read the tools there has nothing a write could hold. */
function menuHeld(page: ConnectorListPage, switching: boolean): boolean {
  return page.canEdit && (page.held || switching);
}

/** Whether a button of the row is too wide to share a phone's line with its words. */
function hasWideButton(
  listing: ConnectorListing,
  page: ConnectorListPage,
): boolean {
  const { difference, addToTeam } = rowExtras(listing, page);
  return (
    difference !== undefined ||
    addToTeam !== undefined ||
    shownNeed(listing) !== null ||
    listing.standing === "ended" ||
    jiraBotsOf(listing.service) !== undefined ||
    listing.standing === "stopped" ||
    slackStanding(listing, page.slack).request !== null
  );
}

function connectVariant(
  listing: ConnectorListing,
  addToTeam: string | undefined,
): "default" | "outline" {
  return addToTeam === undefined && listing.standing !== "connected"
    ? "default"
    : "outline";
}

interface RowParts extends SettledRowProps {
  readonly toolsServer: ConfigurationConnectorServer | null;
  readonly rowBusy: boolean;
  readonly turnOn: TurnOn | null;
  readonly items: readonly ConnectorMenuItem[];
  readonly disconnecting: boolean;
}

function SettledRow(props: RowParts): ReactNode {
  const { page } = props;
  const { service } = props.listing;
  if (page.environmentId !== null && service?.catalogueId === "gitlab")
    return (
      <GitlabRow
        // An open question belongs to one environment.
        key={page.environmentId}
        {...props}
        service={service}
        environmentId={page.environmentId}
      />
    );
  return <RowFrame {...props} addBot={null} details={null} />;
}

/**
 * GitLab's row. Its projects stand under it, and the person's own link to
 * GitLab ends in its menu.
 */
function GitlabRow(
  props: RowParts & {
    readonly service: EnvironmentConnectorSummary;
    readonly environmentId: string;
  },
): ReactNode {
  const { listing, page, service, environmentId } = props;
  const { standing } = listing;
  const held = page.held || props.rowBusy;
  const link = useGitlabLinkQuery(environmentId).data ?? null;
  const [unlinkFrom, setUnlinkFrom] = useState<HTMLElement | null>(null);
  // The bots hear the projects also while GitLab's tools are off.
  const covers = service.events?.status === "connected";
  const changeable = page.canEdit && standing !== "ended";
  // Reads that agree again must not bring back a question they took away.
  if (unlinkFrom !== null && (link === null || !page.canEdit))
    setUnlinkFrom(null);
  return (
    <>
      <RowFrame
        {...props}
        addBot={
          <GitlabAddBot
            listing={listing}
            service={service}
            environmentId={environmentId}
            page={page}
            held={held}
          />
        }
        details={
          covers ? (
            <GitlabProjects
              environmentId={environmentId}
              changeable={changeable}
              held={held}
              onIssue={page.onIssue}
            />
          ) : null
        }
        items={
          link !== null && page.canEdit
            ? [
                {
                  label: UNLINK_MY_ACCOUNT,
                  opensPanel: false,
                  destructive: false,
                  onSelect: setUnlinkFrom,
                },
                ...props.items,
              ]
            : props.items
        }
      />
      {unlinkFrom === null ? null : (
        <GitlabUnlinkDialog
          environmentId={environmentId}
          name={listing.name}
          returnFocusTo={unlinkFrom}
          onClose={() => setUnlinkFrom(null)}
        />
      )}
    </>
  );
}

function useAddTeamAction(
  url: string | undefined,
  page: ConnectorListPage,
): ConnectorMenuItem[] {
  const openLink = useOpenLink();
  if (url === undefined) return [];
  return [
    {
      label: "Add to a team",
      opensPanel: false,
      external: true,
      destructive: false,
      onSelect: () => {
        page.onAddToTeam();
        void openLink(url, "app", null);
      },
    },
  ];
}

function RowFrame(
  props: RowParts & {
    /** A service-specific picker, where it has one. */
    readonly addBot: ReactNode;
    /** What always stands under the row. */
    readonly details: ReactNode;
  },
): ReactNode {
  const { listing, page, slackBots } = props;
  const { service, catalogueId, name } = listing;
  const need = shownNeed(listing);
  const personal = useConfigurationIsPersonal();
  const toolsServer = serverWithTools(props.toolsServer, service, need);
  const usage = useLastUsage(props.usage);
  const usedBy = useRowBots(service, usage, page);
  const [open, setOpen] = useRowPanel(usedBy);
  const adding = useAddedBot(usedBy, () => setOpen("bots"));
  const { difference, addToTeam, teamUrl } = rowExtras(listing, page);
  const teamAction = useAddTeamAction(teamUrl, page);
  const givesBots = page.canEdit && takesBots(service);
  const webhook = useWebhookSwitch({
    listing,
    environmentId: page.environmentId,
    onIssue: page.onIssue,
  });
  const held = rowHeld(page, props.rowBusy);
  const items = useJiraBotsMenu(
    listing,
    page,
    rowMenu(
      [...teamAction, ...ownItems(props, need, personal)],
      slackBots,
      // A connector that is off still offers Tools; its panel says none are
      // listed.
      toolsServer === null ? null : () => setOpen("tools"),
    ),
  );
  return (
    <AddedRow added={adding.added} awaitsBots={awaitsBots(service, usage)}>
      <ConnectorRowHead
        name={name}
        catalogueId={catalogueId}
        wraps={hasWideButton(listing, page)}
        status={
          <Standing
            listing={listing}
            page={page}
            disconnecting={props.disconnecting}
            refusal={webhook.refusal}
            usedBy={open === "bots" ? null : usedBy}
          />
        }
        actions={
          <>
            {difference === undefined ? null : (
              <ConnectorHostsMenu
                hosts={page.overrideHosts}
                targets={difference}
                name={name}
              />
            )}
            <ConnectorBotsButton
              usedBy={props.disconnecting ? listedBots(usedBy) : usedBy}
              expanded={open === "bots"}
              onToggle={() => setOpen(open === "bots" ? null : "bots")}
            />
            {slackBots === null ? (
              <AddConnectorBotButton
                usedBy={usedBy}
                catalogueId={catalogueId}
                canEdit={givesBots}
                adding={adding}
                held={held}
                picker={page.firstBotPicker}
              />
            ) : (
              <AddBotToSlackButton pick={slackBots.pick} held={held} />
            )}
            {props.addBot}
            {addToTeam === undefined ? null : (
              <AddToTeamButton
                url={addToTeam}
                disabled={held}
                size="default"
                variant="default"
                className={undefined}
                onOpen={page.onAddToTeam}
              />
            )}
            <AddJiraBotButton {...props} held={held} />
            <TurnOnButton name={name} turnOn={props.turnOn} />
            <FailureActions look="row" failure={webhook.refusal} />
            <SwitchOnButton
              listing={listing}
              page={page}
              webhook={webhook}
              held={held}
            />
            <ConnectButton
              disconnecting={props.disconnecting}
              listing={listing}
              page={page}
              held={held}
              // Adding a team doesn't repair a lapsed Microsoft sign-in, which
              // reads the same as no team yet.
              variant={connectVariant(listing, addToTeam)}
              wait={slackBots?.wait ?? null}
            />
            <LinearActions
              listing={listing}
              need={need}
              page={page}
              held={held}
            />
            <RowMenu
              listing={listing}
              page={page}
              items={items}
              pending={
                props.rowBusy ||
                props.disconnecting ||
                slackBots?.wait?.pending === true
              }
              held={menuHeld(page, webhook.switching)}
            />
          </>
        }
      />
      {props.details}
      <SettledRowPanel
        listing={listing}
        page={page}
        usedBy={usedBy}
        givesBots={givesBots}
        adding={adding}
        refusal={webhook.refusal}
        rowBusy={props.rowBusy}
        toolsServer={toolsServer}
        open={open}
        onClose={() => setOpen(null)}
      />
    </AddedRow>
  );
}

/** What is open under a settled row. */
function SettledRowPanel(
  props: ListingProps & {
    readonly usedBy: ConnectorBots;
    readonly givesBots: boolean;
    readonly adding: AddingBots;
    /** What Switch on was just refused for. */
    readonly refusal: ConnectorFailureLine | null;
    readonly rowBusy: boolean;
    readonly toolsServer: ConfigurationConnectorServer | null;
    readonly open: "bots" | "tools" | null;
    readonly onClose: () => void;
  },
): ReactNode {
  const { listing, page, toolsServer, open } = props;
  const listed = open === "bots" ? listedBots(props.usedBy) : null;
  const editable =
    page.canEdit && listing.standing !== "unsure" && !props.rowBusy;
  return (
    <ConnectorRowPanel>
      <FailureNote failure={props.refusal} />
      {listed === null ? null : (
        <ConnectorBotList
          usedBy={listed}
          catalogueId={listing.catalogueId}
          canEdit={props.givesBots}
          adding={props.adding}
        />
      )}
      {listed?.onTheirWay === undefined ? null : (
        <BotsOnTheirWay
          bots={listed.onTheirWay}
          held={!editable}
          onContinue={(bot, opener) => page.onAddJiraBot(listing, opener, bot)}
        />
      )}
      {open === "tools" && toolsServer !== null ? (
        <ConnectorToolsPanel
          key={toolsServer.serverId}
          name={listing.name}
          server={toolsServer}
          pageCurrent={page.pageCurrent}
          providers={page.providers}
          canEdit={editable}
          onIssue={(issue) => page.onToolIssue(toolsServer.serverId, issue)}
          onClose={props.onClose}
        />
      ) : null}
    </ConnectorRowPanel>
  );
}

/** What Slack's "⋯" holds before what every connector's does. */
function slackMenu({ wait }: SlackRowBots): readonly ConnectorMenuItem[] {
  return [
    ...(wait === null
      ? []
      : [
          {
            label: "It was turned down",
            opensPanel: false,
            destructive: false,
            onSelect: () => wait.end("turned_down"),
          },
          {
            label: "Cancel",
            opensPanel: false,
            destructive: false,
            onSelect: () => wait.end("dismiss"),
          },
        ]),
  ];
}

interface StandingProps extends ListingProps {
  readonly disconnecting: boolean;
  /** What Switch on was just refused for. */
  readonly refusal: ConnectorFailureLine | null;
  readonly usedBy: ConnectorBots | null;
}

/** What the row says of its connection, as the reads stand. */
function rowLine(
  { listing, page, disconnecting, refusal, usedBy }: StandingProps,
  personal: boolean,
  slack: SlackStanding,
): StandingLine | null {
  if (disconnecting) return { tone: "waiting", line: "Disconnecting" };
  if (refusal !== null) return { tone: "failed", line: refusal.line };
  const need = shownNeed(listing);
  if (need !== null) return linearStandingLine(need, personal);
  if (listing.jiraWait !== null)
    return { tone: "waiting", line: listing.jiraWait.line };
  if (showsNoBots(listing, page.usage))
    return {
      tone: "done",
      line: COPY.noBots(connectorShownAccount(listing.service)),
    };
  return standingLine(listing, slack, usedBy);
}

/**
 * Nothing in the environment tells whether somebody's own server answers, so
 * its row takes that from this computer's agents.
 */
function ReachedStanding(
  props: ListingProps & {
    readonly standing: StandingLine;
    readonly children: (standing: StandingLine) => ReactNode;
  },
): ReactNode {
  const { listing, page, standing, children } = props;
  const { server } = listing;
  if (server === undefined) return children(standing);
  // One that is off asks nobody but keeps its place here: a new reader of the
  // computers draws the whole list again.
  const asks = reachedServer(listing) !== null && standing.tone === "plain";
  const providers = asks ? providersUsing(server, page.reachProviders) : [];
  return (
    <TeamViewingHostBinding unavailable={children(standing)}>
      <McpToolReads providers={providers} lists={[]} polls={false}>
        {(lists) => (
          <ReadStanding
            server={server}
            providers={providers}
            lists={lists}
            standing={standing}
          >
            {children}
          </ReadStanding>
        )}
      </McpToolReads>
    </TeamViewingHostBinding>
  );
}

function ReadStanding(props: {
  readonly server: ConfigurationConnectorServer;
  readonly providers: readonly ProviderId[];
  /** One for each of `providers`. */
  readonly lists: readonly ToolListQuery[];
  readonly standing: StandingLine;
  readonly children: (standing: StandingLine) => ReactNode;
}): ReactNode {
  const { server, providers, lists, standing, children } = props;
  const prefix = useConnectorFailurePrefix();
  const retried = useProvidersAskedAgain(server.item?.key);
  const reads = lists.map((list, at) => ({
    list,
    retried:
      retried.includes(providers[at]) ||
      (providers[at] === "antigravity" && list.isFetching),
  }));
  return children(reachedLine(serverReach(server, reads), standing, prefix));
}

function reachedLine(
  reach: ServerReach,
  standing: StandingLine,
  prefix: string,
): StandingLine {
  switch (reach.kind) {
    case "connected":
      return { tone: "done", line: COPY.connected(standing.line) };
    case "failed":
      return {
        tone: "failed",
        line: `${prefix}${reach.reason} · ${standing.line}`,
      };
    case "unknown":
      return standing;
  }
}

function Standing(props: StandingProps): ReactNode {
  const { listing, page } = props;
  const { name, catalogueId } = listing;
  const personal = useConfigurationIsPersonal();
  const slack = slackStanding(listing, page.slack);
  const standing = rowLine(props, personal, slack);
  const files = needsSentryFileApproval(listing.service);
  const ended = slack.connectAgain || connectorApprovalEnded(listing.service);
  return (
    <>
      {standing === null ? null : (
        <ReachedStanding listing={listing} page={page} standing={standing}>
          {({ tone, line }) => (
            <ConnectorStatus name={name} tone={tone} line={line}>
              {null}
            </ConnectorStatus>
          )}
        </ReachedStanding>
      )}
      {standing !== null && (ended || files) ? (
        <ConnectorLine tone="waiting">
          {files
            ? "Reconnect to let bots open files attached to events and feedback."
            : COPY.approvalEnded(connectorShortName(catalogueId, name))}
        </ConnectorLine>
      ) : null}
      {slack.leftBehind.length === 0 ? null : (
        <ConnectorLine tone="plain">
          {`Still in Slack: ${slack.leftBehind.join(", ")}. Remove ${slack.leftBehind.length === 1 ? "it" : "them"} in Slack.`}
        </ConnectorLine>
      )}
    </>
  );
}

function RowMenu(props: {
  readonly listing: ConnectorListing;
  readonly page: ConnectorListPage;
  readonly items: readonly ConnectorMenuItem[];
  readonly pending: boolean;
  readonly held: boolean;
}): ReactNode {
  const { listing, page, items } = props;
  const { service } = listing;
  const newBot = useNewBotItem(
    "linear",
    service === undefined ? null : connectorShownAccount(service),
  );
  const offersNewBot =
    service?.catalogueId === "linear" &&
    listing.standing === "connected" &&
    page.canEdit &&
    takesBots(service) &&
    listing.need === null;
  return (
    <ConnectorMenu
      name={listing.name}
      items={offersNewBot ? [newBot, ...items] : items}
      pending={props.pending}
      held={props.held}
    />
  );
}

/** What a row shows beside its bots: a computer's own settings, a team to add. */
function rowExtras(listing: ConnectorListing, page: ConnectorListPage) {
  const { server, service } = listing;
  // A bots-only service has no settings a computer could change.
  const difference =
    server !== undefined && service?.tools !== null
      ? page.differences.get(server.serverId)
      : undefined;
  const addToTeam =
    page.canEdit &&
    // No team gets the shared app where a bot can have its own.
    page.teams === null &&
    service !== undefined &&
    "teamsAddUrl" in service
      ? service.teamsAddUrl
      : undefined;
  return {
    difference,
    addToTeam: listing.standing === "connected" ? undefined : addToTeam,
    teamUrl: listing.standing === "connected" ? addToTeam : undefined,
  };
}

/** The menu without Tools, which only a listed server has. */
function ownItems(
  {
    listing,
    page,
    items,
  }: ListingProps & { readonly items: readonly ConnectorMenuItem[] },
  need: LinearNeed | null,
  personal: boolean,
): readonly ConnectorMenuItem[] {
  return [
    ...(personal && need?.kind === "admin"
      ? adminReconnect(listing, page)
      : []),
    // Nothing else can be done while the row offers to stop waiting.
    ...(endsAdminWait(need, personal) ? [] : items),
  ];
}

/** A person who is a Linear admin adds the app without a link to themself. */
function adminReconnect(
  { service, blocked }: ConnectorListing,
  page: ConnectorListPage,
): readonly ConnectorMenuItem[] {
  if (service === undefined || blocked || !page.canEdit) return [];
  return [
    {
      label: COPY.reconnect,
      opensPanel: false,
      destructive: false,
      onSelect: (menu) => page.onReconnect(service, menu),
    },
  ];
}

/** An approval that ended or never came leaves no tools to list. */
function serverWithTools(
  server: ConfigurationConnectorServer | null,
  service: EnvironmentConnectorSummary | undefined,
  need: LinearNeed | null,
): ConfigurationConnectorServer | null {
  return need === null || service?.tools?.status === "connected"
    ? server
    : null;
}

/** All of a row's "⋯". `onTools` is null where it has none. */
function rowMenu(
  own: readonly ConnectorMenuItem[],
  slackBots: SlackRowBots | null,
  onTools: (() => void) | null,
): readonly ConnectorMenuItem[] {
  const items = slackBots === null ? own : [...slackMenu(slackBots), ...own];
  return onTools === null ? items : withTools(items, onTools);
}

/** Tools follows Edit, and leads a menu that has no Edit. */
function withTools(
  items: readonly ConnectorMenuItem[],
  onSelect: () => void,
): readonly ConnectorMenuItem[] {
  const tools: ConnectorMenuItem = {
    label: COPY.tools,
    opensPanel: true,
    destructive: false,
    onSelect,
  };
  const before = items.filter(({ label }) => label === COPY.edit);
  return [
    ...before,
    tools,
    ...items.filter(({ label }) => label !== COPY.edit),
  ];
}

/** Adds a bot to Jira, or goes on with those on their way there. */
function AddJiraBotButton(
  props: SettledRowProps & { readonly held: boolean },
): ReactNode {
  const { listing, page } = props;
  if (
    !page.canEdit ||
    page.environmentId === null ||
    listing.standing === "unsure" ||
    jiraBotsOf(listing.service) === undefined
  )
    return null;
  const { jiraWait } = listing;
  const bot = jiraWait?.bot ?? null;
  return (
    <Button
      data-connector-add=""
      type="button"
      variant={jiraWait === null ? "outline" : "default"}
      aria-label={
        bot === null ? undefined : JIRA_APP_COPY.continuing(bot.title)
      }
      disabled={props.held}
      onClick={(event) => page.onAddJiraBot(listing, event.currentTarget, bot)}
    >
      {jiraWait === null ? JIRA_APP_COPY.addBot : JIRA_APP_COPY.continueAdding}
    </Button>
  );
}

function TurnOnButton(props: {
  readonly name: string;
  readonly turnOn: TurnOn | null;
}): ReactNode {
  const { name, turnOn } = props;
  if (turnOn === null) return null;
  return (
    <Button
      type="button"
      variant="outline"
      aria-label={`${COPY.turnOn} ${name}`}
      disabled={turnOn.disabled}
      onClick={(event) => {
        focusConnectorMenu(event.currentTarget);
        turnOn.press();
      }}
    >
      {COPY.turnOn}
    </Button>
  );
}

/** A refresh can show a signed-out server before Disconnect finishes. */
function offersConnect(
  listing: ConnectorListing,
  disconnecting: boolean,
): boolean {
  if (disconnecting) return false;
  const { standing } = listing;
  return (
    standing === "absent" ||
    (standing === "signed-out" && serverActionOffered(listing))
  );
}

function CancelWait(props: {
  readonly wait: NonNullable<SlackRowBots["wait"]>;
  readonly held: boolean;
}): ReactNode {
  const { wait, held } = props;
  return (
    <Button
      type="button"
      variant="ghost"
      disabled={held || wait.pending}
      onClick={() => wait.end("dismiss")}
    >
      {COPY.cancel}
      {wait.pending ? <MutedAgentSpinner /> : null}
    </Button>
  );
}

/** Slack waits for its admins: the request to copy, and the way back to it. */
function FinishInSlack({
  listing,
  page,
  request,
  disabled,
  wait,
}: ListingProps & {
  readonly request: string;
  readonly disabled: boolean;
  readonly wait: SlackRowBots["wait"];
}): ReactNode {
  return (
    <>
      <CopyMessageButton
        look="row"
        label={COPY.copyMessage}
        message={request}
        shown={false}
        describedBy={undefined}
      />
      <Button
        type="button"
        disabled={disabled}
        onClick={(event) => page.onPress(listing, event.currentTarget)}
      >
        Finish in Slack
        <ArrowUpRight aria-hidden />
      </Button>
      {wait === null ? null : <CancelWait wait={wait} held={page.held} />}
    </>
  );
}

/** Finishes or repairs a connection, or signs in to somebody's own connector. */
function ConnectButton(
  props: ListingProps & {
    readonly variant: "default" | "outline";
    readonly held: boolean;
    readonly disconnecting: boolean;
    /** Slack's wait for its admins, where this person may end it. */
    readonly wait: SlackRowBots["wait"];
  },
): ReactNode {
  const { listing, page } = props;
  const { service, standing, need } = listing;
  if (!page.canEdit || page.environmentId === null) return null;
  const disabled = props.held || listing.blocked;
  const slack = slackStanding(listing, page.slack);
  if (slack.request !== null)
    return (
      <FinishInSlack {...props} request={slack.request} disabled={disabled} />
    );
  // It still works, and signing in again is what repairs it.
  const live =
    service !== undefined &&
    standing !== "unsure" &&
    (slack.connectAgain ||
      connectorApprovalEnded(service) ||
      needsSentryFileApproval(service));
  const shared = onlySharedTeams(page.teams, listing);
  const reconnects =
    ["unfinished", "lost", "ended"].includes(standing) || live || shared;
  // Only a Linear admin can give what is missing.
  if (
    need?.kind === "admin" ||
    (!reconnects && !offersConnect(listing, props.disconnecting))
  )
    return null;
  return (
    <Button
      type="button"
      variant={props.variant}
      disabled={disabled}
      onClick={({ currentTarget }) => {
        if (service !== undefined && (live || need !== null))
          page.onReconnect(service, currentTarget);
        else page.onPress(listing, currentTarget);
      }}
    >
      {reconnects ? COPY.reconnect : COPY.connect}
    </Button>
  );
}

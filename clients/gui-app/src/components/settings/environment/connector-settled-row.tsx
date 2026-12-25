import { useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  CONNECTOR_LIST_COPY as COPY,
  connectorAddress,
} from "@traycer/protocol/environment/connector-list";
import { JIRA_APP_COPY } from "@traycer/protocol/environment/connector-jira-app";
import type { SlackServiceResponse } from "@traycer/protocol/environment/slack-service";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { CopyRequestButton } from "@/components/task-bots/bot-channels/copy-request-button";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import type { GuardedConnectorFence } from "@/hooks/environment/team/use-mcp-servers";
import { AddToTeamButton } from "./add-to-team-button";
import type { ConfigurationWriteIssue } from "./configuration-write-issue";
import { ConnectorBotList, ConnectorBotsButton } from "./connector-bots";
import {
  canToggleConnector,
  connectorBots,
  disconnectRemovesServer,
  serverActionOffered,
  slackStanding,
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
import { ConnectorToolsPanel } from "./connector-tools-panel";
import { DiffersOnLink } from "./environment-host-controls";
import type {
  ConnectorDifference,
  EnvironmentOverrideHost,
} from "./environment-host-controls-model";
import { GitlabProjects } from "./gitlab-projects";
import { RemoveServerDialog } from "./remove-server-dialog";
import { useJiraBotsMenu } from "./use-jira-bots-menu";
import { useRowPanel } from "./use-row-panel";
import { useServerRemoval, useServerSwitch } from "./use-server-writes";

/** What every row of the list takes from the page. */
export interface ConnectorRowPage {
  readonly canEdit: boolean;
  /** A write of the page's own holds the rows' actions. */
  readonly held: boolean;
  readonly usage: ConnectorUsageRead;
  readonly providers: readonly ProviderId[];
  readonly overrideHosts: ReadonlyMap<string, EnvironmentOverrideHost>;
  readonly differences: ReadonlyMap<string, ConnectorDifference>;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}

/** And what the rows of every connector but GitHub take. */
export interface ConnectorListPage extends ConnectorRowPage {
  readonly environmentId: string | null;
  readonly rows: RenderedConnectorRows;
  readonly slack: SlackServiceResponse | null;
  /** The connector whose disconnect is on its way. */
  readonly disconnectingKey: string | null;
  /** Connects or reconnects it, or disconnects one that is connected. */
  readonly onPress: (listing: ConnectorListing, opener: HTMLElement) => void;
  /** Connects a connected service again, for another person's sign-in. */
  readonly onReconnect: (service: EnvironmentConnectorSummary) => void;
  readonly onDisconnect: (
    service: EnvironmentConnectorSummary,
    opener: HTMLElement,
  ) => void;
  readonly onEdit: (
    server: ConfigurationConnectorServer,
    opener: HTMLElement,
  ) => void;
  readonly onAddToTeam: () => void;
  /** Asks which bot should be in Jira. */
  readonly onAddJiraBot: (
    listing: ConnectorListing,
    opener: HTMLElement,
  ) => void;
}

interface SettledRowProps {
  readonly listing: ConnectorListing;
  readonly page: ConnectorListPage;
}

function connectedLine(
  service: EnvironmentConnectorSummary | undefined,
  address: string | null,
): string {
  const jiraBots = jiraBotsOf(service);
  if (jiraBots !== undefined && jiraBots.count > 0)
    return COPY.jiraConnected(jiraBots.siteUrls, jiraBots.count);
  return COPY.connected(connectorShownAccount(service) ?? address);
}

function standingLine(
  listing: ConnectorListing,
  slack: SlackStanding,
): { readonly tone: ConnectorTone; readonly line: string } | null {
  const { server, managed, service } = listing;
  if (slack.request !== null)
    return { tone: "asked", line: "Waiting for approval" };
  if (slack.connectAgain) {
    const account = connectorShownAccount(service);
    return account === null ? null : { tone: "plain", line: account };
  }
  const address =
    server === undefined || managed ? null : connectorAddress(server);
  switch (listing.standing) {
    case "connected":
      return { tone: "done", line: connectedLine(service, address) };
    case "unfinished":
      return { tone: "waiting", line: COPY.unfinished };
    case "signed-out":
      return { tone: "waiting", line: COPY.notLoggedIn(address ?? "") };
    case "off":
      return { tone: "plain", line: COPY.off(address) };
    case "plain":
    case "unsure":
      return address === null ? null : { tone: "plain", line: address };
    case "absent":
      return null;
  }
}

/** A connector's row while nothing is being connected in it. */
export function SettledConnector(props: SettledRowProps): ReactNode {
  const { listing } = props;
  return listing.server === undefined ? (
    <SettledService {...props} />
  ) : (
    <SettledServer {...props} server={listing.server} />
  );
}

/** A service whose tools have no server of their own in the list. */
function SettledService(props: SettledRowProps): ReactNode {
  const { listing, page } = props;
  const { service } = listing;
  return (
    <SettledRow
      {...props}
      toolsServer={null}
      turnOn={null}
      pending={page.disconnectingKey === listing.key}
      items={
        page.canEdit && service !== undefined && listing.standing !== "absent"
          ? [
              {
                label: COPY.disconnect,
                opensPanel: false,
                destructive: true,
                onSelect: (menu) => page.onDisconnect(service, menu),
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
    readonly togglable: boolean;
    readonly enabled: boolean;
    readonly managed: boolean;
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
  ): ConnectorMenuItem => ({ label, destructive, opensPanel: false, onSelect });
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
    ...(can.disconnects
      ? [item(COPY.disconnect, can.managed || can.removes, on.disconnect)]
      : []),
    ...(can.own && !can.removes ? [item(COPY.remove, true, on.remove)] : []),
  ];
}

function SettledServer(
  props: SettledRowProps & { readonly server: ConfigurationConnectorServer },
): ReactNode {
  const { listing, page, server } = props;
  const writes = {
    server,
    displayName: listing.name,
    fence: renderedFence(listing.service, page.rows),
    onIssue: page.onIssue,
  };
  const { switching, setServerEnabled } = useServerSwitch(writes);
  const { removing, removeServer } = useServerRemoval(writes);
  /** The question a press opened, and the "⋯" it came from. */
  const [removal, setRemoval] = useState<{
    readonly disconnects: boolean;
    readonly opener: HTMLElement;
  } | null>(null);
  const can = serverAbilities(listing, serverActionOffered(listing), page);
  // Reads that agree again must not bring back a question they took away.
  if (removal !== null && !can.editable) setRemoval(null);
  const togglable = canToggleConnector(server, page.held);
  const enabled = server.item !== null;
  const { ending } = can;
  const items = serverMenu(
    { ...can, togglable, enabled, managed: listing.managed },
    {
      edit: (menu) => page.onEdit(server, menu),
      toggle: () => setServerEnabled(!enabled),
      disconnect: (menu) => {
        if (can.removes) setRemoval({ disconnects: true, opener: menu });
        else if (ending !== undefined) page.onDisconnect(ending, menu);
        else page.onPress(listing, menu);
      },
      remove: (menu) => setRemoval({ disconnects: false, opener: menu }),
    },
  );
  return (
    <>
      <SettledRow
        {...props}
        toolsServer={server}
        turnOn={
          can.turnsOn
            ? {
                pending: switching,
                disabled: page.held || !togglable || removing,
                press: () => setServerEnabled(true),
              }
            : null
        }
        pending={
          // "Turn on" shows its own progress.
          (switching && !can.turnsOn) ||
          removing ||
          page.disconnectingKey === listing.key
        }
        items={items}
      />
      {removal !== null ? (
        <RemoveServerDialog
          server={server}
          displayName={listing.name}
          disconnects={removal.disconnects}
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
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly press: () => void;
}

/** Someone who may only read the tools there has nothing a write could hold. */
function menuHeld(page: ConnectorListPage, turnOn: TurnOn | null): boolean {
  return page.canEdit && (page.held || turnOn?.pending === true);
}

function SettledRow(
  props: SettledRowProps & {
    readonly toolsServer: ConfigurationConnectorServer | null;
    readonly turnOn: TurnOn | null;
    readonly items: readonly ConnectorMenuItem[];
    readonly pending: boolean;
  },
): ReactNode {
  const { listing, page, toolsServer } = props;
  const { service, catalogueId, name } = listing;
  const bots = connectorBots(service, page.usage);
  const [open, setOpen] = useRowPanel(bots);
  const { difference, addToTeam } = rowExtras(listing, page);
  // A connector that is off still offers Tools; its panel says none are listed.
  const hasTools = toolsServer !== null;
  const editable = page.canEdit && listing.standing !== "unsure";
  const items = useJiraBotsMenu(
    listing,
    page,
    hasTools ? withTools(props.items, () => setOpen("tools")) : props.items,
  );
  return (
    <>
      <ConnectorRowHead
        name={name}
        catalogueId={catalogueId}
        wraps={
          difference !== undefined ||
          addToTeam !== undefined ||
          jiraBotsOf(service) !== undefined
        }
        status={<Standing listing={listing} page={page} />}
        actions={
          <>
            {difference === undefined ? null : (
              <DiffersOnLink
                hosts={page.overrideHosts}
                diffingHostIds={[...difference.keys()]}
                filteredProviderTargets={difference}
                tab="providers"
                providerId={null}
                segment="connectors"
                focusKey={toolsServer?.serverId ?? null}
                returnTo={{ section: "mcp-servers", label: COPY.title }}
                hostFilterLabel={name}
                className={undefined}
              />
            )}
            <ConnectorBotsButton
              bots={bots}
              expanded={open === "bots"}
              onToggle={() => setOpen(open === "bots" ? null : "bots")}
            />
            {addToTeam === undefined ? null : (
              <AddToTeamButton
                url={addToTeam}
                disabled={page.held}
                size="default"
                variant={
                  listing.standing === "connected" ? "outline" : "default"
                }
                className={undefined}
                onOpen={page.onAddToTeam}
              />
            )}
            <AddJiraBotButton {...props} />
            <TurnOnButton name={name} turnOn={props.turnOn} />
            <ConnectButton
              listing={listing}
              page={page}
              // Adding a team doesn't repair a lapsed Microsoft sign-in, which
              // reads the same as no team yet.
              variant={addToTeam === undefined ? "default" : "outline"}
            />
            <ConnectorMenu
              name={name}
              items={items}
              pending={props.pending}
              held={menuHeld(page, props.turnOn)}
            />
          </>
        }
      />
      <ConnectorRowPanel>
        <GitlabProjects
          service={service}
          environmentId={page.environmentId}
          canEdit={page.canEdit}
          held={page.held}
        />
        {open === "bots" && Array.isArray(bots) ? (
          <ConnectorBotList bots={bots} catalogueId={catalogueId} />
        ) : null}
        {open === "tools" && hasTools ? (
          <ConnectorToolsPanel
            // Another server starts afresh; a re-read of this one keeps the draft.
            key={toolsServer.serverId}
            name={name}
            server={toolsServer}
            providers={page.providers}
            canEdit={editable}
            onIssue={page.onIssue}
            onClose={() => setOpen(null)}
          />
        ) : null}
      </ConnectorRowPanel>
    </>
  );
}

function Standing(props: SettledRowProps): ReactNode {
  const { listing, page } = props;
  const slack = slackStanding(listing, page.slack);
  const standing = standingLine(listing, slack);
  return (
    <>
      {standing === null ? null : (
        <ConnectorStatus
          name={listing.name}
          tone={standing.tone}
          line={standing.line}
        >
          {null}
        </ConnectorStatus>
      )}
      {slack.leftBehind.length === 0 ? null : (
        <ConnectorLine tone="plain">
          {`Still in Slack: ${slack.leftBehind.join(", ")}. Remove them in Slack.`}
        </ConnectorLine>
      )}
    </>
  );
}

/** What a row shows beside its bots: a computer's own settings, a team to add. */
function rowExtras(
  { server, service }: ConnectorListing,
  page: ConnectorListPage,
) {
  return {
    // A bots-only service has no settings a computer could change.
    difference:
      server !== undefined && service?.tools !== null
        ? page.differences.get(server.serverId)
        : undefined,
    addToTeam:
      page.canEdit && service !== undefined && "teamsAddUrl" in service
        ? service.teamsAddUrl
        : undefined,
  };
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

function AddJiraBotButton(props: SettledRowProps): ReactNode {
  const { listing, page } = props;
  if (
    !page.canEdit ||
    page.environmentId === null ||
    listing.standing === "unsure" ||
    jiraBotsOf(listing.service) === undefined
  )
    return null;
  return (
    <Button
      type="button"
      variant="outline"
      disabled={page.held}
      onClick={(event) => page.onAddJiraBot(listing, event.currentTarget)}
    >
      {JIRA_APP_COPY.addBot}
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
      disabled={turnOn.disabled || turnOn.pending}
      onClick={turnOn.press}
    >
      {COPY.turnOn}
      {turnOn.pending ? <MutedAgentSpinner /> : null}
    </Button>
  );
}

/** Whether a press can finish the connection, or sign in to it. */
function offersConnect(listing: ConnectorListing): boolean {
  const { standing } = listing;
  return (
    standing === "unfinished" ||
    standing === "absent" ||
    (standing === "signed-out" && serverActionOffered(listing))
  );
}

/** Finishes a connection, or signs in to somebody's own connector. */
function ConnectButton(
  props: SettledRowProps & { readonly variant: "default" | "outline" },
): ReactNode {
  const { listing, page } = props;
  const { service, standing } = listing;
  if (!page.canEdit || page.environmentId === null) return null;
  const disabled = page.held || listing.blocked;
  const slack = slackStanding(listing, page.slack);
  if (slack.connectAgain && service !== undefined)
    return (
      <Button
        type="button"
        disabled={disabled}
        onClick={() => page.onReconnect(service)}
      >
        Connect Slack again
        <ArrowUpRight aria-hidden />
      </Button>
    );
  if (slack.request !== null)
    return (
      <>
        <CopyRequestButton text={slack.request} next size="default" />
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          onClick={(event) => page.onPress(listing, event.currentTarget)}
        >
          Finish in Slack
          <ArrowUpRight aria-hidden />
        </Button>
      </>
    );
  if (!offersConnect(listing)) return null;
  return (
    <Button
      type="button"
      variant={props.variant}
      disabled={disabled}
      onClick={(event) => page.onPress(listing, event.currentTarget)}
    >
      {standing === "unfinished" ? COPY.reconnect : COPY.connect}
    </Button>
  );
}

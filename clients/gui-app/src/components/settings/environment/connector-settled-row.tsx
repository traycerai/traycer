import { useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  CONNECTOR_LIST_COPY as COPY,
  connectorAddress,
} from "@traycer/protocol/environment/connector-list";
import {
  linearNeedLine,
  type LinearNeed,
} from "@traycer/protocol/environment/linear-standing";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type { SlackServiceResponse } from "@traycer/protocol/environment/slack-service";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { CopyRequestButton } from "@/components/task-bots/bot-channels/copy-request-button";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import type { GuardedConnectorFence } from "@/hooks/environment/team/use-mcp-servers";
import { AddToTeamButton } from "./add-to-team-button";
import type { ConfigurationWriteIssue } from "./configuration-write-issue";
import { useConfigurationIsPersonal } from "./configuration-source";
import { ConnectorBotList, ConnectorBotsButton } from "./connector-bots";
import {
  botsStopping,
  canToggleConnector,
  connectorBots,
  disconnectRemovesServer,
  endsAdminWait,
  endsOwnLinear,
  linearWithoutBots,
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
import { connectorShownAccount } from "./connector-selection";
import { ConnectorToolsPanel } from "./connector-tools-panel";
import { DiffersOnLink } from "./environment-host-controls";
import type {
  ConnectorDifference,
  EnvironmentOverrideHost,
} from "./environment-host-controls-model";
import { GitlabProjects } from "./gitlab-projects";
import { LinearActions } from "./linear-row-actions";
import { LinearMenu } from "./linear-unnamed-bot";
import { useKnownConfigurationName } from "./mcp-servers-model";
import { RemoveServerDialog } from "./remove-server-dialog";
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
  /** Asks for its approval again, and never disconnects. */
  readonly onReconnect: (
    service: EnvironmentConnectorSummary,
    opener: HTMLElement,
  ) => void;
  readonly onDisconnect: (
    service: EnvironmentConnectorSummary,
    opener: HTMLElement,
  ) => void;
  readonly onEdit: (
    server: ConfigurationConnectorServer,
    opener: HTMLElement,
  ) => void;
  readonly onAddToTeam: () => void;
}

interface SettledRowProps {
  readonly listing: ConnectorListing;
  readonly page: ConnectorListPage;
}

/** What Linear waits for, where its row says so. */
function shownNeed({ standing, need }: ConnectorListing): LinearNeed | null {
  return standing === "connected" || standing === "unfinished" ? need : null;
}

interface StandingLine {
  readonly tone: ConnectorTone;
  readonly line: string;
}

function needLine(need: LinearNeed, personal: boolean): StandingLine {
  const asked = need.kind === "admin" && need.asked !== null;
  return {
    tone: asked ? "busy" : "waiting",
    line: linearNeedLine(need, personal),
  };
}

function standingLine(
  listing: ConnectorListing,
  slack: SlackStanding,
): StandingLine | null {
  const { server, managed } = listing;
  if (slack.request !== null)
    return { tone: "asked", line: "Waiting for approval" };
  if (slack.connectAgain) {
    const account = connectorShownAccount(listing.service);
    return account === null ? null : { tone: "plain", line: account };
  }
  const address =
    server === undefined || managed ? null : connectorAddress(server);
  switch (listing.standing) {
    case "connected":
      return {
        tone: "done",
        line: COPY.connected(connectorShownAccount(listing.service) ?? address),
      };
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
  const disconnectLabel = useDisconnectLabel(listing);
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
                label: disconnectLabel,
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

/** Linear's names the team, as one workspace can serve several. */
function useDisconnectLabel({ service }: ConnectorListing): string {
  const personal = useConfigurationIsPersonal();
  const team = useKnownConfigurationName();
  return service?.catalogueId === "linear" && !personal && team !== null
    ? COPY.disconnectFor(team)
    : COPY.disconnect;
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
      ? [item(can.disconnectLabel, can.managed || can.removes, on.disconnect)]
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
    readonly bots: readonly ConnectorUsageBot[] | null;
    readonly opener: HTMLElement;
  } | null>(null);
  const can = serverAbilities(listing, serverActionOffered(listing), page);
  // Reads that agree again must not bring back a question they took away.
  if (removal !== null && !can.editable) setRemoval(null);
  const togglable = canToggleConnector(server, page.held);
  const enabled = server.item !== null;
  const { ending } = can;
  const disconnectLabel = useDisconnectLabel(listing);
  const items = serverMenu(
    { ...can, togglable, enabled, managed: listing.managed, disconnectLabel },
    {
      edit: (menu) => page.onEdit(server, menu),
      toggle: () => setServerEnabled(!enabled),
      disconnect: (menu) => {
        if (can.removes)
          setRemoval({
            disconnects: true,
            bots: botsStopping(ending, page.usage),
            opener: menu,
          });
        else if (ending !== undefined) page.onDisconnect(ending, menu);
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
          linear={
            removal.disconnects
              ? endsOwnLinear(ending?.catalogueId, server)
              : false
          }
          bots={removal.bots}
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
  const { listing, page } = props;
  const { service, catalogueId, name } = listing;
  const need = shownNeed(listing);
  const personal = useConfigurationIsPersonal();
  const toolsServer = listsTools(service, need) ? props.toolsServer : null;
  const bots = connectorBots(service, page.usage);
  const [open, setOpen] = useRowPanel(bots);
  const { difference, addToTeam, wraps } = rowExtras(listing, page);
  // A connector that is off still offers Tools; its panel says none are listed.
  const hasTools = toolsServer !== null;
  const editable = page.canEdit && listing.standing !== "unsure";
  const own = ownItems(props, need, personal);
  return (
    <>
      <ConnectorRowHead
        name={name}
        catalogueId={catalogueId}
        wraps={wraps}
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
            <TurnOnButton name={name} turnOn={props.turnOn} />
            <ConnectButton
              listing={listing}
              page={page}
              // Adding a team doesn't repair a lapsed Microsoft sign-in, which
              // reads the same as no team yet.
              variant={addToTeam === undefined ? "default" : "outline"}
            />
            <LinearActions listing={listing} need={need} page={page} />
            <RowMenu
              listing={listing}
              page={page}
              items={hasTools ? withTools(own, () => setOpen("tools")) : own}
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

/** What the row says of its connection, as the reads stand. */
function rowLine(
  listing: ConnectorListing,
  usage: ConnectorListPage["usage"],
  personal: boolean,
  slack: SlackStanding,
): StandingLine | null {
  const need = shownNeed(listing);
  if (need !== null) return needLine(need, personal);
  if (linearWithoutBots(listing, usage))
    return {
      tone: "done",
      line: COPY.noBots(connectorShownAccount(listing.service)),
    };
  return standingLine(listing, slack);
}

function Standing(props: SettledRowProps): ReactNode {
  const { listing, page } = props;
  const personal = useConfigurationIsPersonal();
  const slack = slackStanding(listing, page.slack);
  const standing = rowLine(listing, page.usage, personal, slack);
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

function RowMenu(props: {
  readonly listing: ConnectorListing;
  readonly page: ConnectorListPage;
  readonly items: readonly ConnectorMenuItem[];
  readonly pending: boolean;
  readonly held: boolean;
}): ReactNode {
  return props.listing.service?.catalogueId === "linear" ? (
    <LinearMenu {...props} />
  ) : (
    <ConnectorMenu
      name={props.listing.name}
      items={props.items}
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
    page.canEdit && service !== undefined && "teamsAddUrl" in service
      ? service.teamsAddUrl
      : undefined;
  return {
    difference,
    addToTeam,
    /** Whether the buttons move under the name where the row is narrow. */
    wraps:
      difference !== undefined ||
      addToTeam !== undefined ||
      shownNeed(listing) !== null,
  };
}

/** The menu without Tools, which only a listed server has. */
function ownItems(
  {
    listing,
    page,
    items,
  }: SettledRowProps & { readonly items: readonly ConnectorMenuItem[] },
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
function listsTools(
  service: EnvironmentConnectorSummary | undefined,
  need: LinearNeed | null,
): boolean {
  return need === null || service?.tools?.status === "connected";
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
  const { service, standing, need } = listing;
  if (!page.canEdit || page.environmentId === null) return null;
  const disabled = page.held || listing.blocked;
  const slack = slackStanding(listing, page.slack);
  if (slack.connectAgain && service !== undefined)
    return (
      <Button
        type="button"
        disabled={disabled}
        onClick={({ currentTarget }) =>
          page.onReconnect(service, currentTarget)
        }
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
  // Only a Linear admin can give what is missing.
  if (need?.kind === "admin" || !offersConnect(listing)) return null;
  return (
    <Button
      type="button"
      variant={props.variant}
      disabled={disabled}
      onClick={({ currentTarget }) => {
        if (need !== null && service !== undefined)
          page.onReconnect(service, currentTarget);
        else page.onPress(listing, currentTarget);
      }}
    >
      {standing === "unfinished" ? COPY.reconnect : COPY.connect}
    </Button>
  );
}

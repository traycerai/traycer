import { useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  CONNECTOR_LIST_COPY as COPY,
  connectedWithBots,
  connectorAddress,
  connectorShortName,
} from "@traycer/protocol/environment/connector-list";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type { SlackServiceResponse } from "@traycer/protocol/environment/slack-service";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { CopyRequestButton } from "@/components/task-bots/bot-channels/copy-request-button";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import type { GuardedConnectorFence } from "@/hooks/environment/team/use-mcp-servers";
import { useGitlabLinkQuery } from "@/hooks/environment/use-gitlab-link";
import { AddToTeamButton } from "./add-to-team-button";
import type { ConfigurationWriteIssue } from "./configuration-write-issue";
import {
  connectorApprovalEnded,
  type ConnectorApprovalWait,
} from "./connector-approval";
import { ConnectorBotList, ConnectorBotsButton } from "./connector-bots";
import {
  botsStopping,
  canToggleConnector,
  connectorBots,
  disconnectRemovesServer,
  listedBots,
  serverActionOffered,
  type ConnectorBots,
  slackStanding,
  takesBots,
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
import { GitlabAddBot } from "./gitlab-add-bot";
import { GitlabProjects } from "./gitlab-projects";
import { GitlabUnlinkDialog } from "./gitlab-unlink-dialog";
import { useConfigurationName } from "./mcp-servers-model";
import { RemoveServerDialog } from "./remove-server-dialog";
import type { FirstBotPicker } from "./use-first-bot-picker";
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
  readonly firstBotPicker: FirstBotPicker;
  /** The connector whose disconnect is on its way. */
  readonly disconnectingKey: string | null;
  /** Connects or reconnects it, or disconnects one that is connected. */
  readonly onPress: (listing: ConnectorListing, opener: HTMLElement) => void;
  readonly onDisconnect: (
    service: EnvironmentConnectorSummary,
    opener: HTMLElement,
  ) => void;
  /** Signs in again to one that still works. It keeps working meanwhile. */
  readonly onReconnect: (service: EnvironmentConnectorSummary) => void;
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
}

interface SettledRowProps {
  readonly listing: ConnectorListing;
  readonly page: ConnectorListPage;
}

interface StandingLine {
  readonly tone: ConnectorTone;
  readonly line: string;
}

/** A Slack that waits for its admins, or that somebody has to connect again. */
function slackLine(
  { service }: ConnectorListing,
  { request }: SlackStanding,
): StandingLine | null {
  if (request !== null) return { tone: "asked", line: "Waiting for approval" };
  const account = connectorShownAccount(service);
  return account === null ? null : { tone: "plain", line: account };
}

/** Where a server of the person's own is; one Traycer manages shows none. */
function ownAddress({ server, managed }: ConnectorListing): string | null {
  return server === undefined || managed ? null : connectorAddress(server);
}

function standingLine(
  listing: ConnectorListing,
  slack: SlackStanding,
): StandingLine | null {
  if (slack.request !== null || slack.connectAgain)
    return slackLine(listing, slack);
  const address = ownAddress(listing);
  switch (listing.standing) {
    case "connected":
      return {
        tone: "done",
        line: COPY.connected(connectorShownAccount(listing.service) ?? address),
      };
    case "unfinished":
      return { tone: "waiting", line: COPY.unfinished };
    case "lost":
      return { tone: "failed", line: COPY.notConnected };
    case "ended":
      return {
        tone: "warning",
        line: COPY.accessEnded(
          listing.name,
          connectorShownAccount(listing.service),
        ),
      };
    case "signed-out":
      return { tone: "waiting", line: COPY.notLoggedIn(address ?? "") };
    case "off":
      return { tone: "plain", line: COPY.off(address) };
    case "plain":
    case "unsure":
      return address === null ? null : { tone: "plain", line: address };
    // It has a row of its own.
    case "approval":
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
                apart: false,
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
  ): ConnectorMenuItem => ({
    label,
    destructive,
    opensPanel: false,
    apart: false,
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
    readonly bots: readonly ConnectorUsageBot[] | null;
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
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly press: () => void;
}

/** Someone who may only read the tools there has nothing a write could hold. */
function menuHeld(page: ConnectorListPage, turnOn: TurnOn | null): boolean {
  return page.canEdit && (page.held || turnOn?.pending === true);
}

interface RowParts extends SettledRowProps {
  readonly toolsServer: ConfigurationConnectorServer | null;
  readonly turnOn: TurnOn | null;
  readonly items: readonly ConnectorMenuItem[];
  readonly pending: boolean;
}

function SettledRow(props: RowParts): ReactNode {
  const { listing, page } = props;
  const { service } = listing;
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
  const { catalogueId, name } = listing;
  const slack = slackStanding(listing, page.slack);
  const standing = standingLine(listing, slack);
  return (
    <RowFrame
      {...props}
      usedBy={connectorBots(service, page.usage)}
      addBot={null}
      status={
        <>
          <Standing name={listing.name} standing={standing} />
          {standing !== null && connectorApprovalEnded(service) ? (
            <ConnectorLine tone="waiting">
              {COPY.approvalEnded(connectorShortName(catalogueId, name))}
            </ConnectorLine>
          ) : null}
          {slack.leftBehind.length === 0 ? null : (
            <ConnectorLine tone="plain">
              {`Still in Slack: ${slack.leftBehind.join(", ")}. Remove them in Slack.`}
            </ConnectorLine>
          )}
        </>
      }
      details={null}
    />
  );
}

/**
 * GitLab's row. Its line counts the bots, its projects stand under it, and the
 * person's own link to GitLab ends in its menu.
 */
function GitlabRow(
  props: RowParts & {
    readonly service: EnvironmentConnectorSummary;
    readonly environmentId: string;
  },
): ReactNode {
  const { listing, page, service, environmentId } = props;
  const { standing } = listing;
  const place = useConfigurationName();
  const link = useGitlabLinkQuery(environmentId).data ?? null;
  const [unlinkFrom, setUnlinkFrom] = useState<HTMLElement | null>(null);
  const bots = botsStopping(service, page.usage)?.length ?? 0;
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
        usedBy={null}
        addBot={
          <GitlabAddBot
            listing={listing}
            service={service}
            environmentId={environmentId}
            page={page}
          />
        }
        status={
          <Standing
            name={listing.name}
            standing={
              standing === "connected"
                ? {
                    tone: "done",
                    line: connectedWithBots(
                      connectorShownAccount(service),
                      bots,
                    ),
                  }
                : standingLine(listing, slackStanding(listing, page.slack))
            }
          />
        }
        details={
          covers ? (
            <GitlabProjects
              environmentId={environmentId}
              changeable={changeable}
              held={page.held}
              onIssue={page.onIssue}
            />
          ) : null
        }
        items={gitlabMenu(
          props.items,
          place,
          link !== null && page.canEdit
            ? { whose: link.username ?? listing.name, onSelect: setUnlinkFrom }
            : null,
        )}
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

/** GitLab's Disconnect says whom it is for, beside an Unlink that is one's own. */
function gitlabMenu(
  items: readonly ConnectorMenuItem[],
  place: string,
  unlink: { readonly whose: string; readonly onSelect: MenuPress } | null,
): readonly ConnectorMenuItem[] {
  const own =
    unlink === null
      ? []
      : [
          {
            label: COPY.unlink(unlink.whose),
            opensPanel: false,
            destructive: false,
            apart: false,
            onSelect: unlink.onSelect,
          },
        ];
  const ends = ({ label }: ConnectorMenuItem): boolean =>
    label === COPY.disconnect;
  return [
    ...items.filter((item) => !ends(item)),
    ...own,
    ...items.filter(ends).map((item) => ({
      ...item,
      label: COPY.disconnectFor(place),
      apart: true,
    })),
  ];
}

function RowFrame(
  props: RowParts & {
    readonly usedBy: ConnectorBots;
    /** The way to its first bot, where the row has none. */
    readonly addBot: ReactNode;
    readonly status: ReactNode;
    /** What always stands under the row. */
    readonly details: ReactNode;
  },
): ReactNode {
  const { listing, page, toolsServer, usedBy } = props;
  const { service, catalogueId, name } = listing;
  const [open, setOpen] = useRowPanel(usedBy);
  const listed = open === "bots" ? listedBots(usedBy) : null;
  const { difference, addToTeam } = rowExtras(listing, page);
  // A connector that is off still offers Tools; its panel says none are listed.
  const hasTools = toolsServer !== null;
  const editable = page.canEdit && listing.standing !== "unsure";
  const givesBots = page.canEdit && takesBots(service);
  return (
    <>
      <ConnectorRowHead
        name={name}
        catalogueId={catalogueId}
        wraps={
          difference !== undefined ||
          addToTeam !== undefined ||
          listing.standing === "ended"
        }
        status={props.status}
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
              usedBy={usedBy}
              catalogueId={catalogueId}
              canEdit={givesBots}
              expanded={open === "bots"}
              onToggle={() => setOpen(open === "bots" ? null : "bots")}
            />
            {props.addBot}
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
            <ConnectorMenu
              name={name}
              items={
                hasTools
                  ? withTools(props.items, () => setOpen("tools"))
                  : props.items
              }
              pending={props.pending}
              held={menuHeld(page, props.turnOn)}
            />
          </>
        }
      />
      {props.details}
      <ConnectorRowPanel>
        {listed === null ? null : (
          <ConnectorBotList
            usedBy={listed}
            catalogueId={catalogueId}
            canEdit={givesBots}
          />
        )}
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

function Standing(props: {
  readonly name: string;
  readonly standing: StandingLine | null;
}): ReactNode {
  const { name, standing } = props;
  return standing === null ? null : (
    <ConnectorStatus name={name} tone={standing.tone} line={standing.line}>
      {null}
    </ConnectorStatus>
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
    apart: false,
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

/** Whether a press can finish the connection, repair it, or sign in to it. */
function offersConnect(listing: ConnectorListing): boolean {
  const { standing } = listing;
  return (
    standing === "unfinished" ||
    standing === "lost" ||
    standing === "ended" ||
    standing === "absent" ||
    (standing === "signed-out" && serverActionOffered(listing))
  );
}

/** Finishes or repairs a connection, or signs in to somebody's own connector. */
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
  const live =
    service !== undefined &&
    standing !== "unsure" &&
    connectorApprovalEnded(service);
  if (!live && !offersConnect(listing)) return null;
  const reconnects =
    standing === "unfinished" ||
    standing === "lost" ||
    standing === "ended" ||
    live;
  return (
    <Button
      type="button"
      variant={props.variant}
      disabled={disabled}
      onClick={(event) => {
        if (live) page.onReconnect(service);
        else page.onPress(listing, event.currentTarget);
      }}
    >
      {reconnects ? COPY.reconnect : COPY.connect}
    </Button>
  );
}

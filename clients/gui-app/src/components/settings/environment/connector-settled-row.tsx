import { useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  CONNECTOR_LIST_COPY as COPY,
  connectedWithBots,
  connectorAddress,
} from "@traycer/protocol/environment/connector-list";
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
import { ConnectorBotsCount } from "./connector-bots";
import {
  botsStopping,
  canToggleConnector,
  connectorBots,
  disconnectRemovesServer,
  hasNoBots,
  serverActionOffered,
  type ConnectorBots,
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
  ConnectorStatusCount,
  type ConnectorMenuEntry,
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
import { ADD_BOT_TO_SLACK } from "./mcp-skills-copy";
import { RemoveServerDialog } from "./remove-server-dialog";
import { AddBotToSlackButton, SlackPickItems } from "./slack-bot-pick";
import type { FirstBotPicker } from "./use-first-bot-picker";
import { useSlackRowBots, type SlackRowBots } from "./use-slack-row-bots";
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
  /** Connects a connected service again, for another person's sign-in. */
  readonly onReconnect: (service: EnvironmentConnectorSummary) => void;
  readonly onDisconnect: (
    service: EnvironmentConnectorSummary,
    opener: HTMLElement,
    /** What it costs, where the row can say more than the question would. */
    reach: string | null,
  ) => void;
  readonly onEdit: (
    server: ConfigurationConnectorServer,
    opener: HTMLElement,
  ) => void;
  readonly onAddToTeam: () => void;
}

interface ListingProps {
  readonly listing: ConnectorListing;
  readonly page: ConnectorListPage;
}

interface SettledRowProps extends ListingProps {
  /** Null on every row but Slack's. */
  readonly slackBots: SlackRowBots | null;
}

interface StandingLine {
  readonly tone: ConnectorTone;
  readonly line: string;
}

/** The address of a server the environment's admins added themselves. */
function ownAddress({ server, managed }: ConnectorListing): string | null {
  return server === undefined || managed ? null : connectorAddress(server);
}

function standingLine(
  listing: ConnectorListing,
  slack: SlackStanding,
): StandingLine | null {
  if (slack.request !== null)
    return { tone: "asked", line: "Waiting for approval" };
  if (slack.connectAgain) {
    const account = connectorShownAccount(listing.service);
    return account === null ? null : { tone: "plain", line: account };
  }
  const address = ownAddress(listing);
  switch (listing.standing) {
    case "connected":
      return {
        tone: "done",
        line: COPY.connected(connectorShownAccount(listing.service) ?? address),
      };
    case "unfinished":
      return { tone: "waiting", line: COPY.unfinished };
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
    case "absent":
      return null;
  }
}

/** A connector's row while nothing is being connected in it. */
export function SettledConnector(props: ListingProps): ReactNode {
  return props.listing.catalogueId === "slack" ? (
    <SettledSlack {...props} />
  ) : (
    <SettledListing {...props} slackBots={null} />
  );
}

function SettledSlack(props: ListingProps): ReactNode {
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
                label: slackBots?.disconnect ?? COPY.disconnect,
                opensPanel: false,
                destructive: true,
                apart: false,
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
      ? [item(can.disconnectLabel, can.managed || can.removes, on.disconnect)]
      : []),
    ...(can.own && !can.removes ? [item(COPY.remove, true, on.remove)] : []),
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
  // Slack's bots go with its service, whatever its tools server is called.
  const ending =
    can.ending ?? (slackBots === null ? undefined : listing.service);
  const items = serverMenu(
    {
      ...can,
      togglable,
      enabled,
      managed: listing.managed,
      disconnectLabel: slackBots?.disconnect ?? COPY.disconnect,
    },
    {
      edit: (menu) => page.onEdit(server, menu),
      toggle: () => setServerEnabled(!enabled),
      disconnect: (menu) => {
        if (can.removes) setRemoval({ disconnects: true, opener: menu });
        else if (ending !== undefined)
          page.onDisconnect(ending, menu, slackBots?.reach ?? null);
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

/** Whether a button of the row is too wide to share a phone's line with its words. */
function hasWideButton(
  listing: ConnectorListing,
  page: ConnectorListPage,
  firstBot: SlackRowBots["pick"],
): boolean {
  const { difference, addToTeam } = rowExtras(listing, page);
  return (
    difference !== undefined ||
    addToTeam !== undefined ||
    firstBot !== null ||
    listing.standing === "ended" ||
    slackStanding(listing, page.slack).connectAgain
  );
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
  const firstBot = firstSlackPick(listing, page, props.slackBots);
  return (
    <RowFrame
      {...props}
      firstBot={firstBot}
      addBot={<AddBotToSlackButton pick={firstBot} held={page.held} />}
      status={<Standing listing={listing} page={page} />}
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
        firstBot={null}
        addBot={
          <GitlabAddBot
            listing={listing}
            service={service}
            environmentId={environmentId}
            page={page}
          />
        }
        status={
          <StandingStatus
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
            count={null}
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
    readonly firstBot: SlackRowBots["pick"];
    /** The way to its first bot, where the row has none. */
    readonly addBot: ReactNode;
    readonly status: ReactNode;
    /** What always stands under the row. */
    readonly details: ReactNode;
  },
): ReactNode {
  const { listing, page, toolsServer, slackBots } = props;
  const { catalogueId, name } = listing;
  const [toolsOpen, setToolsOpen] = useState(false);
  const { difference, addToTeam } = rowExtras(listing, page);
  // A connector that is off still offers Tools; its panel says none are listed.
  const hasTools = toolsServer !== null;
  const editable = page.canEdit && listing.standing !== "unsure";
  return (
    <>
      <ConnectorRowHead
        name={name}
        catalogueId={catalogueId}
        wraps={hasWideButton(listing, page, props.firstBot)}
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
              items={rowMenu(
                props.items,
                slackBots,
                hasTools ? () => setToolsOpen(true) : null,
              )}
              pending={props.pending || slackBots?.wait?.pending === true}
              held={menuHeld(page, props.turnOn)}
            />
          </>
        }
      />
      {props.details}
      <ConnectorRowPanel>
        {toolsOpen && hasTools ? (
          <ConnectorToolsPanel
            // Another server starts afresh; a re-read of this one keeps the draft.
            key={toolsServer.serverId}
            name={name}
            server={toolsServer}
            providers={page.providers}
            canEdit={editable}
            onIssue={page.onIssue}
            onClose={() => setToolsOpen(false)}
          />
        ) : null}
      </ConnectorRowPanel>
    </>
  );
}

/** What Slack's "⋯" holds before what every connector's does. */
function slackMenu({
  pick,
  wait,
}: SlackRowBots): readonly ConnectorMenuEntry[] {
  return [
    ...(wait === null
      ? []
      : [
          {
            label: "It was turned down",
            opensPanel: false,
            destructive: false,
            apart: false,
            onSelect: () => wait.end("turned_down"),
          },
          {
            label: "Cancel",
            opensPanel: false,
            destructive: false,
            apart: false,
            onSelect: () => wait.end("dismiss"),
          },
        ]),
    ...(pick === null
      ? []
      : [{ label: ADD_BOT_TO_SLACK, list: <SlackPickItems pick={pick} /> }]),
  ];
}

/** The bots Slack's row offers to add while none is there. */
function firstSlackPick(
  { service }: ConnectorListing,
  page: ConnectorListPage,
  slackBots: SlackRowBots | null,
): SlackRowBots["pick"] {
  return slackBots !== null && hasNoBots(service, page.usage)
    ? slackBots.pick
    : null;
}

/** "3 bots". Only Slack, where they are added one by one, says it has none. */
function botsCount(
  { service, catalogueId }: ConnectorListing,
  page: ConnectorListPage,
): ReactNode {
  if (catalogueId === "slack" && hasNoBots(service, page.usage))
    return "No bots yet";
  const bots = connectorBots(service, page.usage);
  return bots === null ? null : (
    <ConnectorBotsCount bots={bots} opens={page.canEdit} />
  );
}

function Standing(props: ListingProps): ReactNode {
  const { listing, page } = props;
  const slack = slackStanding(listing, page.slack);
  const standing = standingLine(listing, slack);
  const count = botsCount(listing, page);
  return (
    <>
      {standing === null && count !== null ? (
        <ConnectorLine tone="plain">{count}</ConnectorLine>
      ) : null}
      <StandingStatus name={listing.name} standing={standing} count={count} />
      {slack.leftBehind.length === 0 ? null : (
        <ConnectorLine tone="plain">
          {`Still in Slack: ${slack.leftBehind.join(", ")}. Remove them in Slack.`}
        </ConnectorLine>
      )}
    </>
  );
}

function StandingStatus(props: {
  readonly name: string;
  readonly standing: StandingLine | null;
  readonly count: ReactNode;
}): ReactNode {
  const { name, standing, count } = props;
  return standing === null ? null : (
    <ConnectorStatus name={name} tone={standing.tone} line={standing.line}>
      {count === null ? null : (
        <ConnectorStatusCount>{count}</ConnectorStatusCount>
      )}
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

/** All of a row's "⋯". `onTools` is null where it has none. */
function rowMenu(
  own: readonly ConnectorMenuItem[],
  slackBots: SlackRowBots | null,
  onTools: (() => void) | null,
): readonly ConnectorMenuEntry[] {
  const items = slackBots === null ? own : [...slackMenu(slackBots), ...own];
  return onTools === null ? items : withTools(items, onTools);
}

/** Tools follows Edit, and leads a menu that has no Edit. */
function withTools(
  items: readonly ConnectorMenuEntry[],
  onSelect: () => void,
): readonly ConnectorMenuEntry[] {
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

/** Whether a press can finish the connection, or sign in to it. */
function offersConnect(listing: ConnectorListing): boolean {
  const { standing } = listing;
  return (
    standing === "unfinished" ||
    standing === "ended" ||
    standing === "absent" ||
    (standing === "signed-out" && serverActionOffered(listing))
  );
}

/** Finishes a connection, or signs in to somebody's own connector. */
function ConnectButton(
  props: ListingProps & { readonly variant: "default" | "outline" },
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
      {standing === "unfinished" || standing === "ended"
        ? COPY.reconnect
        : COPY.connect}
    </Button>
  );
}

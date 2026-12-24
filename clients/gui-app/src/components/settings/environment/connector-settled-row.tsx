import { useState, type ReactNode } from "react";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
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
  serverAddress,
  type ConnectorListing,
  type RenderedConnectorRows,
} from "./connector-list-model";
import {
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
import { RemoveServerDialog } from "./remove-server-dialog";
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
  /** The connector whose disconnect is on its way. */
  readonly disconnectingKey: string | null;
  /** Connects or reconnects it, or disconnects one that is connected. */
  readonly onPress: (listing: ConnectorListing, opener: HTMLElement) => void;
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

function standingLine(
  listing: ConnectorListing,
): { readonly tone: ConnectorTone; readonly line: string } | null {
  const { server, managed } = listing;
  const address =
    server === undefined || managed ? null : serverAddress(server);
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
  return (
    <SettledRow
      {...props}
      toolsServer={null}
      turnOn={null}
      pending={page.disconnectingKey === listing.key}
      items={
        page.canEdit && service !== undefined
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
  const togglable = canToggleConnector(server, page.held);
  const enabled = server.item !== null;
  const { ending } = can;
  const item = (
    label: string,
    destructive: boolean,
    onSelect: (menu: HTMLButtonElement) => void,
  ): ConnectorMenuItem => ({ label, destructive, opensPanel: false, onSelect });
  const items: ConnectorMenuItem[] = [];
  if (can.own)
    items.push(item(COPY.edit, false, (menu) => page.onEdit(server, menu)));
  if (can.own && togglable)
    items.push(
      item(enabled ? COPY.turnOff : COPY.turnOn, false, () =>
        setServerEnabled(!enabled),
      ),
    );
  if (can.disconnects)
    items.push(
      item(COPY.disconnect, listing.managed || can.removes, (menu) => {
        if (can.removes) setRemoval({ disconnects: true, opener: menu });
        else if (ending !== undefined) page.onDisconnect(ending, menu);
        else page.onPress(listing, menu);
      }),
    );
  if (can.own && !can.removes)
    items.push(
      item(COPY.remove, true, (menu) =>
        setRemoval({ disconnects: false, opener: menu }),
      ),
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
        pending={switching || removing || page.disconnectingKey === listing.key}
        items={items}
      />
      {page.canEdit && removal !== null ? (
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
  const [open, setOpen] = useState<"bots" | "tools" | null>(null);
  const bots = connectorBots(service, page.usage);
  const { difference, addToTeam } = rowExtras(listing, page);
  const hasTools = toolsServer !== null && toolsServer.item !== null;
  const editable = page.canEdit && listing.standing !== "unsure";
  // Reading the tools takes nothing a write could hold.
  const menuHeld = page.held && page.canEdit;
  return (
    <>
      <ConnectorRowHead
        name={name}
        catalogueId={catalogueId}
        wraps={difference !== undefined || addToTeam !== undefined}
        status={<Standing listing={listing} />}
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
            <ConnectorMenu
              name={name}
              items={
                hasTools
                  ? withTools(props.items, () => setOpen("tools"))
                  : props.items
              }
              pending={props.pending}
              held={menuHeld}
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

function Standing(props: { readonly listing: ConnectorListing }): ReactNode {
  const { listing } = props;
  const standing = standingLine(listing);
  return standing === null ? null : (
    <ConnectorStatus
      name={listing.name}
      tone={standing.tone}
      line={standing.line}
    >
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

/** Finishes a connection, or signs in to somebody's own connector. */
function ConnectButton(
  props: SettledRowProps & { readonly variant: "default" | "outline" },
): ReactNode {
  const { listing, page } = props;
  const { standing } = listing;
  if (
    !page.canEdit ||
    page.environmentId === null ||
    !(
      standing === "unfinished" ||
      (standing === "signed-out" && serverActionOffered(listing))
    )
  )
    return null;
  return (
    <Button
      type="button"
      variant={props.variant}
      disabled={page.held || listing.blocked}
      onClick={(event) => page.onPress(listing, event.currentTarget)}
    >
      {standing === "unfinished" ? COPY.reconnect : COPY.connect}
    </Button>
  );
}

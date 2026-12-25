import { useState, type ReactNode } from "react";
import { X } from "lucide-react";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { Button } from "@/components/ui/button";
import { AddToBot } from "./add-to-bot";
import { useConfigurationIsPersonal } from "./configuration-source";
import { CopyMessageButton } from "./connector-attempt";
import { ConnectorBotList, ConnectorBotsButton } from "./connector-bots";
import type { ConnectorListing } from "./connector-list-model";
import {
  ConnectorMenu,
  ConnectorRowHead,
  ConnectorRowPanel,
  ConnectorStatus,
  type ConnectorMenuItem,
} from "./connector-list-row";
import type { ConnectorListPage } from "./connector-settled-row";
import { useKnownConfigurationName } from "./mcp-servers-model";
import {
  noTeamsBots,
  ownTeamsConnection,
  sharedTeamsBots,
  teamsBots,
  teamsStanding,
  type TeamsRowConnection,
  type TeamsStanding,
} from "./teams-connection-model";
import { teamsRequestText } from "./teams-request";
import { useRowPanel } from "./use-row-panel";
import type { TeamsListing } from "./use-teams-listing";

const TEAMS = "teams";
const ADD_A_BOT = "Add a bot to Teams";
const CANCEL_REQUEST = "Cancel request";

interface TeamsRowProps {
  readonly listing: ConnectorListing;
  readonly page: ConnectorListPage;
  readonly teams: TeamsListing;
  readonly connection: TeamsRowConnection;
}

/** Teams' row, where each bot has an app of its own there. */
export function TeamsConnectionRow(props: TeamsRowProps): ReactNode {
  const { listing, page, connection } = props;
  const { name } = listing;
  const connected = connection.state === "connected";
  const read = connected ? teamsBots(page.usage) : sharedTeamsBots(page.usage);
  const standing = teamsStanding(connection, read);
  // What needs somebody takes the bots' place on a connected row.
  const counted =
    !connected || (standing.request === null && standing.signIn === null);
  const empty = connected && counted && noTeamsBots(read);
  const more = read?.more ?? 0;
  const bots =
    counted && read !== null && read.bots.length + more > 0 ? read.bots : null;
  const [open, setOpen] = useRowPanel(bots);
  return (
    <>
      <ConnectorRowHead
        name={name}
        catalogueId={TEAMS}
        wraps
        status={
          <ConnectorStatus
            name={name}
            tone={standing.tone}
            line={standing.line}
          >
            {null}
          </ConnectorStatus>
        }
        actions={
          <>
            <ConnectorBotsButton
              bots={bots}
              more={more}
              expanded={open === "bots"}
              onToggle={() => setOpen(open === "bots" ? null : "bots")}
            />
            {page.canEdit ? (
              <TeamsActions
                {...props}
                standing={standing}
                empty={empty}
                sharedApp={!connected && read !== null}
              />
            ) : null}
          </>
        }
      />
      <ConnectorRowPanel>
        {open === "bots" && Array.isArray(bots) ? (
          <ConnectorBotList bots={bots} more={more} catalogueId={TEAMS} />
        ) : null}
      </ConnectorRowPanel>
    </>
  );
}

/** Where the connection stands, for a chat that waits for Teams. */
export function TeamsVisitStanding(props: {
  readonly teams: TeamsListing | null;
}): ReactNode {
  const connection = ownTeamsConnection(props.teams, TEAMS);
  if (connection === null) return null;
  const { tone, line, request } = teamsStanding(connection, null);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <ConnectorStatus name="Teams" tone={tone} line={line}>
        {null}
      </ConnectorStatus>
      <CopyTeamsRequest request={request} />
    </div>
  );
}

function CopyTeamsRequest({
  request,
}: Pick<TeamsStanding, "request">): ReactNode {
  return request === null ? null : (
    <CopyMessageButton
      message={teamsRequestText(request.request, {
        bot: null,
        approved: request.approved,
        cannotAdd: null,
      })}
      label={COPY.copyRequest}
      describedBy={undefined}
    />
  );
}

function TeamsActions(
  props: TeamsRowProps & {
    readonly standing: TeamsStanding;
    /** Connected, and no bot is in Teams yet. */
    readonly empty: boolean;
    /** The shared app works on while the new connection is asked for. */
    readonly sharedApp: boolean;
  },
): ReactNode {
  const { listing, page, teams, connection, standing } = props;
  const { request, signIn } = standing;
  const held = page.held || teams.changing;
  return (
    <>
      <CopyTeamsRequest request={request} />
      {signIn === null ? null : (
        <Button
          type="button"
          disabled={held}
          onClick={() => teams.connect.start("sign_in")}
        >
          {signIn}
        </Button>
      )}
      {connection.state === "connected" ? (
        <ConnectedActions
          teams={teams}
          connection={connection}
          service={listing.service}
          page={page}
          held={held}
          empty={props.empty}
        />
      ) : (
        <>
          {connection.state === "asked" &&
          connection.request?.ask === "full" ? (
            <PickBot
              page={page}
              label="Ask for less access"
              held={held}
              onPick={teams.askForLess}
            />
          ) : null}
          {connection.state === "asked" &&
          connection.request === null ? null : (
            <Button
              type="button"
              variant="muted"
              size="icon"
              aria-label={CANCEL_REQUEST}
              disabled={held}
              onClick={() => teams.change("cancel")}
            >
              <X />
            </Button>
          )}
          {props.sharedApp ? (
            <TeamsMenu
              service={listing.service}
              page={page}
              changing={teams.changing}
              items={[]}
            />
          ) : null}
        </>
      )}
    </>
  );
}

/** A button that opens the environment's bots. */
function PickBot(props: {
  readonly page: ConnectorListPage;
  readonly label: string;
  readonly held: boolean;
  readonly onPick: (bot: ConnectorUsageBot, opener: HTMLElement) => void;
}): ReactNode {
  const { environmentId } = props.page;
  const [open, setOpen] = useState(false);
  if (AddToBot === null || environmentId === null) return null;
  return (
    <AddToBot
      environmentId={environmentId}
      catalogueId={TEAMS}
      open={open}
      onOpenChange={setOpen}
      onPick={props.onPick}
      trigger={
        <Button type="button" variant="outline" disabled={props.held}>
          {props.label}
        </Button>
      }
    />
  );
}

function menuItem(
  label: string,
  onSelect: ConnectorMenuItem["onSelect"],
): ConnectorMenuItem {
  return { label, opensPanel: false, destructive: false, onSelect };
}

/** The "⋯", which ends with Disconnect. */
function TeamsMenu(props: {
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly page: ConnectorListPage;
  readonly changing: boolean;
  readonly items: readonly ConnectorMenuItem[];
}): ReactNode {
  const { service, page, changing } = props;
  const environment = useKnownConfigurationName();
  const personal = useConfigurationIsPersonal();
  const disconnect =
    personal || environment === null
      ? COPY.disconnect
      : `${COPY.disconnect} for ${environment}`;
  return (
    <ConnectorMenu
      name="Teams"
      items={[
        ...props.items,
        ...(service === undefined
          ? []
          : [
              {
                ...menuItem(disconnect, (menu) =>
                  page.onDisconnect(service, menu, null),
                ),
                destructive: true,
              },
            ]),
      ]}
      pending={changing || page.disconnectingKey === TEAMS}
      held={page.held || changing}
    />
  );
}

function ConnectedActions(props: {
  readonly teams: TeamsListing;
  readonly connection: Extract<TeamsRowConnection, { state: "connected" }>;
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly page: ConnectorListPage;
  readonly held: boolean;
  readonly empty: boolean;
}): ReactNode {
  const { teams, connection, service, page, empty } = props;
  const { environmentId } = page;
  const [picking, setPicking] = useState(false);
  const items: readonly ConnectorMenuItem[] = [
    ...(AddToBot === null ? [] : [menuItem(ADD_A_BOT, () => setPicking(true))]),
    ...(connection.access === "each" && connection.signIn === null
      ? [
          connection.fullAsked === null
            ? menuItem("Ask for full access", () => teams.change("ask_full"))
            : menuItem(CANCEL_REQUEST, () => teams.change("cancel")),
        ]
      : []),
  ];
  return (
    <>
      {empty ? (
        <PickBot
          page={page}
          label={ADD_A_BOT}
          held={props.held}
          onPick={teams.addBot}
        />
      ) : null}
      <span className="relative inline-flex">
        <TeamsMenu
          service={service}
          page={page}
          changing={teams.changing}
          items={items}
        />
        {AddToBot === null || environmentId === null ? null : (
          <AddToBot
            environmentId={environmentId}
            catalogueId={TEAMS}
            open={picking}
            onOpenChange={setPicking}
            onPick={teams.addBot}
            // The menu's "⋯", which the list of bots opens in place of.
            trigger={
              <span
                aria-hidden
                className="pointer-events-none absolute inset-0"
              />
            }
          />
        )}
      </span>
    </>
  );
}

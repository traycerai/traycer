import { TEAMS_OWN_APPS_USAGE_KEY } from "@traycer/protocol/environment/connector-teams-app";
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import { useState, type ReactNode } from "react";
import { X } from "lucide-react";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { Button } from "@/components/ui/button";
import { AddToBotButton } from "./add-to-bot-button";
import { AddToBotPicker, type PickableBot } from "./add-to-bot-picker";
import { useDisconnectLabel } from "./connector-row-actions";
import { CopyMessageButton } from "./connector-attempt";
import { ConnectorBotList, ConnectorBotsButton } from "./connector-bots";
import { listedBots, type ConnectorListing } from "./connector-list-model";
import {
  ConnectorMenu,
  ConnectorRowHead,
  ConnectorRowPanel,
  ConnectorStatus,
  type ConnectorMenuItem,
} from "./connector-list-row";
import type { ConnectorListPage } from "./connector-settled-row";
import {
  ownTeamsConnection,
  sharedTeamsBots,
  teamsBots,
  teamsStanding,
  teamsUse,
  type TeamsRowConnection,
  type TeamsStanding,
} from "./teams-connection-model";
import { teamsRequestText } from "./teams-request";
import { usePickableBots } from "./use-pickable-bots";
import { useLastUsage, useRowPanel } from "./use-row-panel";
import type { TeamsListing } from "./use-teams-listing";

const TEAMS = "teams";
const ADD_TO_BOT = "Add Teams to a bot";
const ASK_FOR_LESS = "Ask for less access";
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
  const { environmentId } = page;
  const connected = connection.state === "connected";
  const usage = useLastUsage(page.usage);
  const read = connected ? teamsBots(usage) : sharedTeamsBots(usage);
  const standing = teamsStanding(connection, read);
  const usedBy = teamsUse(environmentId, read);
  const [open, setOpen] = useRowPanel(usedBy);
  const listed = open === "bots" ? listedBots(usedBy) : null;
  const addsIn =
    connected && page.canEdit && connection.signIn === null
      ? environmentId
      : null;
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
              usedBy={usedBy}
              expanded={open === "bots"}
              onToggle={() => setOpen(open === "bots" ? null : "bots")}
            />
            {addsIn === null ? null : (
              <AddToBotButton
                title={ADD_TO_BOT}
                place={connected ? connection.organization : null}
                environmentId={addsIn}
                catalogueId={TEAMS}
                triggersOn={null}
                using={[]}
                adding={null}
                held={page.held || props.teams.changing}
              />
            )}
            {page.canEdit ? (
              <TeamsActions
                {...props}
                standing={standing}
                sharedApp={!connected && read !== null}
              />
            ) : null}
          </>
        }
      />
      {listed === null ? null : (
        <ConnectorRowPanel>
          <ConnectorBotList
            usedBy={{ ...listed, inChannels: ownApps(usage) }}
            catalogueId={TEAMS}
            canEdit={false}
            adding={null}
          />
        </ConnectorRowPanel>
      )}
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
      look="row"
      message={teamsRequestText(request.request, {
        bot: null,
        approved: request.approved,
        cannotAdd: null,
      })}
      shown={false}
      label={COPY.copyRequest}
      describedBy={undefined}
    />
  );
}

function TeamsActions(
  props: TeamsRowProps & {
    readonly standing: TeamsStanding;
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
        <ConnectedMenu
          teams={teams}
          connection={connection}
          service={listing.service}
          page={page}
        />
      ) : (
        <>
          {connection.state === "asked" &&
          connection.request?.ask === "full" &&
          page.environmentId !== null ? (
            <AskForLess
              environmentId={page.environmentId}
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

/** Picks the bot that goes on once the lesser access is asked for. */
function AskForLess(props: {
  readonly environmentId: string;
  readonly held: boolean;
  readonly onPick: (bot: PickableBot, opener: HTMLElement | null) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const bots = usePickableBots(props.environmentId, open);
  return (
    <AddToBotPicker
      title={ASK_FOR_LESS}
      open={open}
      onOpenChange={setOpen}
      bots={bots}
      taken={null}
      onPick={props.onPick}
      onNewBot={null}
    >
      <Button type="button" variant="outline" disabled={props.held}>
        {ASK_FOR_LESS}
      </Button>
    </AddToBotPicker>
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
  const disconnect = useDisconnectLabel();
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

function ConnectedMenu(props: {
  readonly teams: TeamsListing;
  readonly connection: Extract<TeamsRowConnection, { state: "connected" }>;
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly page: ConnectorListPage;
}): ReactNode {
  const { teams, connection, service, page } = props;
  const items: readonly ConnectorMenuItem[] =
    connection.access === "each" && connection.signIn === null
      ? [
          connection.fullAsked === null
            ? menuItem("Ask for full access", () => teams.change("ask_full"))
            : menuItem(CANCEL_REQUEST, () => teams.change("cancel")),
        ]
      : [];
  return (
    <TeamsMenu
      service={service}
      page={page}
      changing={teams.changing}
      items={items}
    />
  );
}

function ownApps(usage: ConnectorUsageRead) {
  const row =
    usage && usage !== "loading"
      ? usage.installs.find(
          (entry) =>
            entry.provider === "teams" &&
            entry.installKey === TEAMS_OWN_APPS_USAGE_KEY,
        )
      : undefined;
  return new Set(row?.complete ? row.bots.map(usageBotKey) : []);
}

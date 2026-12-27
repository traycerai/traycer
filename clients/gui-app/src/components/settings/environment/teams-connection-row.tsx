import { useState, type ReactNode } from "react";
import { X } from "lucide-react";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { Button } from "@/components/ui/button";
import { AddToBotButton } from "./add-to-bot-button";
import { AddToBotPicker, type PickableBot } from "./add-to-bot-picker";
import { useConfigurationIsPersonal } from "./configuration-source";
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
import { useKnownConfigurationName } from "./mcp-servers-model";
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

/**
 * Full access being asked for takes the bots' place, not the way to add one. A
 * missing sign-in takes both.
 */
function addsWithoutCount(
  connection: TeamsRowConnection,
  addsIn: string | null,
): string | null {
  if (connection.state !== "connected") return null;
  return connection.signIn === null ? addsIn : null;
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
  // What needs somebody takes the bots' place on a connected row.
  const counted =
    !connected || (standing.request === null && standing.signIn === null);
  const usedBy = teamsUse(environmentId, counted ? read : null);
  const [open, setOpen] = useRowPanel(usedBy);
  const listed = open === "bots" ? listedBots(usedBy) : null;
  const addsIn = connected && page.canEdit ? environmentId : null;
  const addsInstead = counted ? null : addsWithoutCount(connection, addsIn);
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
            {addsInstead === null ? null : (
              <AddTeamsToBot
                connection={connection}
                environmentId={addsInstead}
                held={page.held}
                variant="outline"
                size="default"
              />
            )}
            <ConnectorBotsButton
              usedBy={usedBy}
              whenNone={
                addsIn === null ? null : (
                  <AddTeamsToBot
                    connection={connection}
                    environmentId={addsIn}
                    held={page.held}
                    variant="default"
                    size="default"
                  />
                )
              }
              expanded={open === "bots"}
              onToggle={() => setOpen(open === "bots" ? null : "bots")}
            />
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
            usedBy={listed}
            catalogueId={TEAMS}
            // Its own "Add to a bot" follows.
            canEdit={false}
            adding={null}
          />
          {addsIn === null ? null : (
            <div className="flex min-w-0 justify-end border-t py-2">
              <AddTeamsToBot
                connection={connection}
                environmentId={addsIn}
                held={page.held}
                variant="outline"
                size="sm"
              />
            </div>
          )}
        </ConnectorRowPanel>
      )}
    </>
  );
}

function AddTeamsToBot(props: {
  readonly connection: TeamsRowConnection;
  readonly environmentId: string;
  readonly held: boolean;
  readonly variant: "default" | "outline";
  readonly size: "default" | "sm";
}): ReactNode {
  return (
    <AddToBotButton
      title={ADD_TO_BOT}
      place={
        props.connection.state === "connected"
          ? props.connection.organization
          : null
      }
      environmentId={props.environmentId}
      catalogueId={TEAMS}
      triggersOn={null}
      using={[]}
      adding={null}
      variant={props.variant}
      size={props.size}
      held={props.held}
    />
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

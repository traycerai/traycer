import { useState, useSyncExternalStore, type ReactNode } from "react";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import {
  githubStandsConnected,
  type EnvironmentConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import {
  CONNECTOR_LIST_COPY as COPY,
  CONNECTOR_LIST_SERVICES,
  connectorAddress,
  connectorShortName,
} from "@traycer/protocol/environment/connector-list";
import type { ConnectorServicesResult } from "@/hooks/environment/use-connector-services";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { ConnectorAttempt, ConnectorAttemptFailed } from "./connector-attempt";
import {
  connectorConfigured,
  connectorSwitchedOff,
  matchesSearch,
  slackStanding,
  type ConnectorListing,
  type SlackStanding,
} from "./connector-list-model";
import {
  ConnectorRow,
  ConnectorRowHead,
  ConnectorStatus,
  ConnectorTile,
} from "./connector-list-row";
import { DiscordBotPicker } from "./discord-bot-picker";
import { DISCORD, type DiscordShown } from "./discord-connection-model";
import { DiscordUnread } from "./discord-connection-row";
import { discordEntryRows } from "./discord-entries";
import {
  ConnectorsToAdd,
  NoConnectorMatches,
  YourConnectors,
  type AddCustom,
  type ConnectorCategory,
} from "./connector-list";
import {
  connectorKey,
  environmentReturns,
  selectConnectorReturn,
  subscribeReturns,
  type ReturnView,
} from "./connector-return-broker";
import {
  SettledConnector,
  type ConnectorListPage,
  type ConnectorRowPage,
} from "./connector-settled-row";
import { GithubListRow } from "./github-list-row";
import { useDiscordListing } from "./use-discord-listing";

const NO_RETURNS: readonly ReturnView[] = [];
const GITHUB = "github";

/** What the list knows of GitHub, which has a line for each of its accounts. */
export interface GithubListing {
  readonly connection: GithubConnection;
  readonly hasService: boolean;
  readonly managed: readonly ConfigurationConnectorServer[];
  readonly legacy: readonly ConfigurationConnectorServer[];
}

interface EntryRowState {
  /** What needs the person comes first. */
  readonly rank: number;
  readonly connecting: boolean;
  readonly connected: boolean;
  readonly attempted: boolean;
  readonly content: ReactNode;
}

/** One connector as the list places it. */
interface Entry {
  readonly key: string;
  /** Names it for focus. The rows of one service share it. */
  readonly connector: string;
  readonly category: string | null;
  readonly words: readonly string[];
  /** Null while it is a tile. */
  readonly row: EntryRowState | null;
  readonly name: string;
  /** Null where a press on its tile can do nothing. */
  readonly connect: ((opener: HTMLElement) => void) | null;
}

const NEEDS_THE_PERSON = 0;
const NEEDS_A_LOGIN = 1;
const SETTLED = 2;

export function EnvironmentConnectorList(props: {
  readonly page: ConnectorListPage;
  readonly services: ConnectorServicesResult;
  readonly listings: readonly ConnectorListing[];
  readonly github: GithubListing;
  /** A service that is added without a browser trip, while it is added. */
  readonly addingKey: string | null;
  /** False when the services couldn't be read, so none can be offered. */
  readonly offersServices: boolean;
  readonly search: string;
  readonly onSearch: (value: string) => void;
  /** Null where the person can't change connectors. */
  readonly onAddCustom: AddCustom | null;
}): ReactNode {
  const { page, search } = props;
  const { environmentId } = page;
  const discord = useDiscordListing(page, props.services);
  const [category, setCategory] = useState<ConnectorCategory>(null);
  /** The connectors this visit has connected or tried to, the latest first. */
  const [touched, setTouched] = useState<readonly string[]>([]);
  const returns = useSyncExternalStore(subscribeReturns, () =>
    environmentId === null ? NO_RETURNS : environmentReturns(environmentId),
  );
  const searched = search.trim() !== "";
  const entries = [
    githubEntry(props.github, page),
    ...props.listings.flatMap((listing) =>
      discord.kind !== "ordinary" && listing.key === DISCORD
        ? discordEntries(listing, discord, page)
        : listingEntry(listing, page, {
            attempt: page.canEdit
              ? listingAttempt(listing, environmentId, returns)
              : null,
            adding: props.addingKey === listing.key,
          }),
    ),
  ].filter((entry) => entry !== null);
  const fresh = entries.flatMap(({ connector, row }) =>
    row?.attempted === true && !touched.includes(connector) ? [connector] : [],
  );
  if (fresh.length > 0) setTouched([...fresh, ...touched]);
  const found = searched
    ? entries.filter((entry) => matchesSearch(search, entry.words))
    : entries;
  const place = new Map(
    [
      ...touched,
      ...CONNECTOR_LIST_SERVICES.map(({ id }) => id).filter(
        (id) => !touched.includes(id),
      ),
    ].map((key, index) => [key, index]),
  );
  const rows = found
    .flatMap(({ key, connector, row }) =>
      row === null ? [] : [{ key, connector, ...row }],
    )
    .sort(
      (first, second) =>
        first.rank - second.rank ||
        (place.get(first.connector) ?? place.size) -
          (place.get(second.connector) ?? place.size),
    );
  const tiles = found.filter(
    (entry) =>
      entry.row === null &&
      (searched || category === null || entry.category === category),
  );
  return (
    <>
      {rows.length === 0 ? null : (
        <YourConnectors count={rows.length}>
          {rows.map((row) => (
            <EntryRow key={row.key} connector={row.connector} row={row} />
          ))}
        </YourConnectors>
      )}
      {props.offersServices && (tiles.length > 0 || !searched) ? (
        <ConnectorsToAdd
          count={tiles.length}
          category={category}
          onCategory={searched ? null : setCategory}
        >
          {tiles
            .toSorted(
              (first, second) =>
                serviceIndex(first.key) - serviceIndex(second.key),
            )
            .map(({ key, name, connect }) => (
              <ConnectorTile
                key={key}
                connector={key}
                name={name}
                held={page.held}
                onPress={
                  connect === null
                    ? null
                    : (tile) => {
                        // Its row must be in sight, whatever was searched for.
                        props.onSearch("");
                        connect(tile);
                      }
                }
              />
            ))}
        </ConnectorsToAdd>
      ) : null}
      {searched && rows.length === 0 && tiles.length === 0 ? (
        <NoConnectorMatches
          search={search.trim()}
          onAddCustom={props.onAddCustom}
        />
      ) : null}
      {discord.kind === "servers" && page.canEdit ? (
        <DiscordBotPicker picker={discord.listing.picker} />
      ) : null}
    </>
  );
}

/** GitHub by itself, for a page that couldn't read the other connectors. */
export function GithubAlone(props: {
  readonly page: ConnectorRowPage;
  readonly github: GithubListing;
}): ReactNode {
  const entry = githubEntry(props.github, props.page);
  // Unread accounts have nothing to say beside the read that failed.
  if (entry === null || props.github.connection.row === undefined) return null;
  const { key, name, row, connect } = entry;
  return row === null ? (
    <ConnectorsToAdd count={1} category={null} onCategory={null}>
      <ConnectorTile
        connector={key}
        name={name}
        held={props.page.held}
        onPress={connect}
      />
    </ConnectorsToAdd>
  ) : (
    <YourConnectors count={1}>
      <EntryRow connector={key} row={row} />
    </YourConnectors>
  );
}

function EntryRow(props: {
  readonly connector: string;
  readonly row: EntryRowState;
}): ReactNode {
  const { connector, row } = props;
  return (
    <ConnectorRow
      connector={connector}
      connecting={row.connecting}
      connected={row.connected}
    >
      {row.content}
    </ConnectorRow>
  );
}

function serviceIndex(key: string): number {
  return CONNECTOR_LIST_SERVICES.findIndex(({ id }) => id === key);
}

/** The attempt to connect a listing, whichever of its two names it began under. */
function listingAttempt(
  listing: ConnectorListing,
  environmentId: string | null,
  returns: readonly ReturnView[],
): ReturnView | null {
  if (environmentId === null) return null;
  const serverId = (listing.server ?? listing.folded)?.serverId;
  const catalogueId = listing.service?.catalogueId;
  const find = (key: string): ReturnView | null =>
    returns.find((view) => view.key === key) ?? null;
  return selectConnectorReturn(
    catalogueId === undefined
      ? null
      : find(connectorKey(environmentId, catalogueId, null)),
    serverId === undefined
      ? null
      : find(connectorKey(environmentId, null, serverId)),
  );
}

function listingEntry(
  listing: ConnectorListing,
  page: ConnectorListPage,
  now: { readonly attempt: ReturnView | null; readonly adding: boolean },
): Entry {
  const { key, name, catalogueId, standing } = listing;
  const connected = standing === "connected";
  const { attempt } = now;
  const failed = attempt?.state.kind === "failed";
  const slack = slackStanding(listing, page.slack);
  const shown =
    failed && standsWithoutAttempt(attempt, connected, slack) ? null : attempt;
  const entry = {
    key,
    connector: key,
    name,
    category: serviceCategory(catalogueId),
    words: listing.words,
    connect:
      page.canEdit && page.environmentId !== null && !listing.blocked
        ? (opener: HTMLElement) => page.onPress(listing, opener)
        : null,
  };
  if (now.adding)
    return {
      ...entry,
      row: {
        rank: NEEDS_THE_PERSON,
        connecting: true,
        connected: false,
        attempted: true,
        content: <AddingConnector name={name} catalogueId={catalogueId} />,
      },
    };
  if (shown !== null) {
    const identity = { view: shown, title: name, catalogueId };
    return {
      ...entry,
      row: {
        rank: NEEDS_THE_PERSON,
        connecting: !failed,
        connected,
        attempted: true,
        content: failed ? (
          <ConnectorAttemptFailed {...identity} />
        ) : (
          <ConnectorAttempt {...identity} />
        ),
      },
    };
  }
  const asked = slack.request !== null;
  if (standing === "absent" && !asked && slack.leftBehind.length === 0)
    return { ...entry, row: null };
  return {
    ...entry,
    row: {
      rank: asked ? NEEDS_THE_PERSON : standingRank(standing),
      connecting: false,
      connected,
      attempted: false,
      content: <SettledConnector listing={listing} page={page} />,
    },
  };
}

/** Discord's servers, or its tile while there are none. */
function discordEntries(
  listing: ConnectorListing,
  discord: Exclude<DiscordShown, { readonly kind: "ordinary" }>,
  page: ConnectorListPage,
): readonly Entry[] {
  const servers = discord.kind === "servers" ? discord.listing.servers : [];
  const shared = {
    connector: DISCORD,
    name: listing.name,
    category: serviceCategory(DISCORD),
    words: [...listing.words, ...servers.map((server) => server.name)],
    connect: null,
  };
  if (discord.kind === "unread")
    return [
      {
        ...shared,
        key: DISCORD,
        row: {
          rank: SETTLED,
          connecting: false,
          connected: false,
          attempted: false,
          content: (
            <DiscordUnread fetching={discord.fetching} retry={discord.retry} />
          ),
        },
      },
    ];
  const { addBot, answered } = discord.listing;
  const rows = discordEntryRows(discord.listing, page);
  // It has a server, so it is no tile. Which one isn't known yet.
  if (rows.length === 0 && !answered && listing.standing !== "absent")
    return [];
  if (rows.length === 0)
    return [
      {
        ...shared,
        key: DISCORD,
        row: null,
        connect:
          page.canEdit && page.environmentId !== null
            ? (opener) => addBot(null, opener)
            : null,
      },
    ];
  return rows.map(({ key, needsThePerson, ...row }) => ({
    ...shared,
    key,
    row: { ...row, rank: needsThePerson ? NEEDS_THE_PERSON : SETTLED },
  }));
}

/** Whether a failed attempt has nothing to add to how its connector stands. */
function standsWithoutAttempt(
  attempt: ReturnView,
  connected: boolean,
  slack: SlackStanding,
): boolean {
  // It took nothing from a connector that is still connected.
  if (connected) return !slack.connectAgain;
  // Slack's request page never sends the person back, so their trip runs out.
  return (
    attempt.failure?.code === "connector_state_expired" &&
    slack.request !== null
  );
}

function standingRank(standing: ConnectorListing["standing"]): number {
  if (standing === "unfinished") return NEEDS_THE_PERSON;
  return standing === "signed-out" ? NEEDS_A_LOGIN : SETTLED;
}

function serviceCategory(catalogueId: string | null): string | null {
  return (
    CONNECTOR_LIST_SERVICES.find(({ id }) => id === catalogueId)?.category ??
    null
  );
}

function githubEntry(
  github: GithubListing,
  page: ConnectorRowPage,
): Entry | null {
  const { connection, managed, legacy } = github;
  const row: EnvironmentConnectorSummary | undefined = connection.row;
  const accounts = connection.row?.github.accounts ?? [];
  const { attempt } = connection;
  const holds = accounts.length + managed.length + legacy.length > 0;
  if (!github.hasService && !holds && attempt === null) return null;
  const connected =
    githubStandsConnected(accounts) ||
    legacy.some(
      (server) => connectorConfigured(server) || connectorSwitchedOff(server),
    );
  const category = serviceCategory(GITHUB);
  const connecting = attempt !== null && attempt.state.kind !== "failed";
  return {
    key: GITHUB,
    connector: GITHUB,
    name: "GitHub",
    category,
    words: [
      "GitHub",
      category ?? "",
      ...accounts.map((account) => account.accountLogin ?? ""),
      ...managed.map((server) => server.managedGithub?.accountLogin ?? ""),
      ...legacy.flatMap((server) => [server.name, connectorAddress(server)]),
    ],
    connect: page.canEdit ? () => connection.connect(null) : null,
    // Accounts that couldn't be read are a line in the list, not an offer.
    row:
      holds || attempt !== null || row === undefined
        ? {
            rank:
              attempt !== null || (holds && !connected)
                ? NEEDS_THE_PERSON
                : SETTLED,
            connecting,
            connected,
            attempted: attempt !== null,
            content: (
              <GithubListRow
                page={page}
                connection={connection}
                managed={managed}
                legacy={legacy}
              />
            ),
          }
        : null,
  };
}

/** A service that needs no login, while it is added. */
function AddingConnector(props: {
  readonly name: string;
  readonly catalogueId: string | null;
}): ReactNode {
  const { name, catalogueId } = props;
  return (
    <ConnectorRowHead
      name={name}
      catalogueId={catalogueId}
      wraps={false}
      status={
        <ConnectorStatus
          name={name}
          tone="busy"
          line={COPY.connecting(connectorShortName(catalogueId, name))}
        >
          {null}
        </ConnectorStatus>
      }
      actions={null}
    />
  );
}

import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { subscribeConnectorReveal } from "@/stores/settings/connectors-page-store";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import {
  githubStandsConnected,
  type GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";
import {
  CONNECTOR_LIST_COPY as COPY,
  CONNECTOR_LIST_SERVICES,
  connectorAddress,
  connectorShortName,
} from "@traycer/protocol/environment/connector-list";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import {
  connectorApprovalEnded,
  connectorApprovalWait,
} from "./connector-approval";
import { ConnectorApprovalRow } from "./connector-approval-row";
import { ConnectorAttempt, ConnectorAttemptFailed } from "./connector-attempt";
import {
  connectorConfigured,
  connectorSwitchedOff,
  matchesSearch,
  repairedBots,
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
  const [category, setCategory] = useState<ConnectorCategory>(null);
  useEffect(() => subscribeConnectorReveal(() => setCategory(null)), []);
  /** The connectors this visit has connected or tried to, the latest first. */
  const [touched, setTouched] = useState<readonly string[]>([]);
  const returns = useSyncExternalStore(subscribeReturns, () =>
    environmentId === null ? NO_RETURNS : environmentReturns(environmentId),
  );
  const searched = search.trim() !== "";
  const entries = [
    githubEntry(props.github, page),
    ...props.listings.map((listing) =>
      listingEntry(listing, page, {
        attempt: page.canEdit
          ? listingAttempt(listing, environmentId, returns)
          : null,
        adding: props.addingKey === listing.key,
      }),
    ),
  ].filter((entry) => entry !== null);
  const touchedSet = new Set(touched);
  const fresh = entries.flatMap(({ key, row }) =>
    row?.attempted === true && !touchedSet.has(key) ? [key] : [],
  );
  if (fresh.length > 0) setTouched([...fresh, ...touched]);
  const found = searched
    ? entries.filter((entry) => matchesSearch(search, entry.words))
    : entries;
  const place = new Map(
    [
      ...touched,
      ...CONNECTOR_LIST_SERVICES.map(({ id }) => id).filter(
        (id) => !touchedSet.has(id),
      ),
    ].map((key, index) => [key, index]),
  );
  const rows = found
    .flatMap(({ key, row }) => (row === null ? [] : [{ key, ...row }]))
    .sort(
      (first, second) =>
        first.rank - second.rank ||
        (place.get(first.key) ?? place.size) -
          (place.get(second.key) ?? place.size),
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
            <EntryRow key={row.key} connector={row.key} row={row} />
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
  // One whose approval ended still asks for something: what its Reconnect
  // came to has to show.
  const connected =
    standing === "connected" && !connectorApprovalEnded(listing.service);
  const { attempt } = now;
  const failed = attempt?.state.kind === "failed";
  const slack = slackStanding(listing, page.slack);
  const shown =
    failed && standsWithoutAttempt(attempt, connected, slack) ? null : attempt;
  const entry = {
    key,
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
    const identity = {
      view: shown,
      title: name,
      catalogueId,
      bots: repairedBots(listing.service, page.usage),
    };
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
  if (standing === "absent" && !slackHasRow(slack))
    return { ...entry, row: null };
  const wait = connectorApprovalWait(listing.service);
  if (standing === "approval" && wait !== null) {
    const approved = wait.phase === "approved";
    return {
      ...entry,
      row: {
        rank: NEEDS_THE_PERSON,
        // The admin's yes lights the row up, as a finished connection does.
        connecting: !approved,
        connected: approved,
        attempted: false,
        content: (
          <ConnectorApprovalRow listing={listing} page={page} wait={wait} />
        ),
      },
    };
  }
  return {
    ...entry,
    row: {
      rank: standingRank(listing, slack),
      connecting: false,
      connected,
      attempted: false,
      content: <SettledConnector listing={listing} page={page} />,
    },
  };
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

/** Slack keeps its row unconnected while it waits, or while bots are left there. */
function slackHasRow({ request, leftBehind }: SlackStanding): boolean {
  return request !== null || leftBehind.length > 0;
}

function standingRank(
  { standing, service }: ConnectorListing,
  slack: SlackStanding,
): number {
  if (
    slack.request !== null ||
    standing === "unfinished" ||
    standing === "lost" ||
    connectorApprovalEnded(service)
  )
    return NEEDS_THE_PERSON;
  return standing === "signed-out" ? NEEDS_A_LOGIN : SETTLED;
}

function serviceCategory(catalogueId: string | null): string | null {
  return (
    CONNECTOR_LIST_SERVICES.find(({ id }) => id === catalogueId)?.category ??
    null
  );
}

/** Whether something of GitHub's is being connected here, or just failed to. */
function githubAttempted({
  attempt,
  listOpen,
  connects,
}: GithubListing["connection"]): boolean {
  return attempt !== null || listOpen || connects.length > 0;
}

function githubConnected(
  accounts: readonly GithubConnectorAccount[],
  { legacy }: GithubListing,
): boolean {
  return (
    githubStandsConnected(accounts) ||
    legacy.some(
      (server) => connectorConfigured(server) || connectorSwitchedOff(server),
    )
  );
}

function githubWords(
  accounts: readonly GithubConnectorAccount[],
  { managed, legacy }: GithubListing,
): readonly string[] {
  return [
    ...accounts.map((account) => account.accountLogin ?? ""),
    ...managed.map((server) => server.managedGithub?.accountLogin ?? ""),
    ...legacy.flatMap((server) => [server.name, connectorAddress(server)]),
  ];
}

function githubEntry(
  github: GithubListing,
  page: ConnectorRowPage,
): Entry | null {
  const { connection, managed, legacy } = github;
  const { row } = connection;
  const accounts = row?.github.accounts ?? [];
  const attempted = githubAttempted(connection);
  const holds = accounts.length + managed.length + legacy.length > 0;
  if (!github.hasService && !holds && !attempted) return null;
  const connected = githubConnected(accounts, github);
  const category = serviceCategory(GITHUB);
  return {
    key: GITHUB,
    name: "GitHub",
    category,
    words: ["GitHub", category ?? "", ...githubWords(accounts, github)],
    connect: page.canEdit ? connection.connect : null,
    // Accounts that couldn't be read are a line in the list, not an offer.
    row:
      holds || attempted || row === undefined
        ? {
            rank:
              attempted || (holds && !connected) ? NEEDS_THE_PERSON : SETTLED,
            connecting:
              connection.waiting ||
              connection.connects.some(({ code }) => code === null),
            connected,
            attempted,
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

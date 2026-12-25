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
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { ConnectorAttempt, ConnectorAttemptFailed } from "./connector-attempt";
import { attemptPhase } from "./connector-attempt-status";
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
import {
  followContents,
  pressPart,
  UNREAD_LIST,
  type ListAttempt,
  type ListPart,
} from "./connector-list-parts";
import {
  ConnectorParts,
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
  /** Null while it is not being connected. */
  readonly attempt: ListAttempt | null;
  readonly connected: boolean;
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
  /** How many connectors the page's own forms have saved. */
  readonly saved: number;
  readonly search: string;
  readonly onSearch: (value: string) => void;
  /** Null where the person can't change connectors. */
  readonly onAddCustom: AddCustom | null;
}): ReactNode {
  const { page, search } = props;
  const { environmentId } = page;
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
  const fresh = entries.flatMap(({ key, row }) =>
    row !== null && row.attempt !== null && !touched.includes(key) ? [key] : [],
  );
  if (fresh.length > 0) setTouched([...fresh, ...touched]);
  const { open, onOpen, category, onCategory, yours, toAdd } = useListParts(
    entries,
    props.offersServices,
    props.saved,
  );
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
    .flatMap(({ key, row }) => (row === null ? [] : [{ key, ...row }]))
    .sort(
      (first, second) =>
        first.rank - second.rank ||
        (place.get(first.key) ?? place.size) -
          (place.get(second.key) ?? place.size),
    );
  const tiles = props.offersServices
    ? found.filter(
        (entry) =>
          entry.row === null &&
          (searched || category === null || entry.category === category),
      )
    : [];
  const offered = searched ? tiles.length : toAdd;
  const switched = !searched && yours > 0 && toAdd > 0;
  return (
    <>
      <ConnectorParts
        open={switched ? open : null}
        onOpen={onOpen}
        yoursCount={yours}
        yours={
          rows.length === 0 ? null : (
            <YourConnectors count={switched ? null : rows.length}>
              {rows.map((row) => (
                <EntryRow key={row.key} connector={row.key} row={row} />
              ))}
            </YourConnectors>
          )
        }
        toAddCount={toAdd}
        toAdd={
          offered === 0 ? null : (
            <ConnectorsToAdd
              count={switched ? null : offered}
              category={category}
              onCategory={searched ? null : onCategory}
            >
              <ServiceTiles
                tiles={tiles}
                held={page.held}
                onSearch={props.onSearch}
              />
            </ConnectorsToAdd>
          )
        }
      />
      {searched && rows.length === 0 && tiles.length === 0 ? (
        <NoConnectorMatches
          search={search.trim()}
          onAddCustom={props.onAddCustom}
        />
      ) : null}
      <UnseenRows entries={entries} found={found} of={touched} />
    </>
  );
}

/**
 * Keeps the rows a search hid of the connectors this visit has tried to
 * connect mounted out of sight, so that how a Connect ends is still announced.
 */
function UnseenRows(props: {
  readonly entries: readonly Entry[];
  readonly found: readonly Entry[];
  readonly of: readonly string[];
}): ReactNode {
  const shown = new Set(props.found.map(({ key }) => key));
  return props.entries.map(({ key, row }) =>
    row === null || shown.has(key) || !props.of.includes(key) ? null : (
      <div key={key} hidden data-connector={key}>
        {row.content}
      </div>
    ),
  );
}

/**
 * The open part, the category of what can be added, and how many connectors
 * each part holds, whatever is searched for.
 */
function useListParts(
  entries: readonly Entry[],
  offersServices: boolean,
  saved: number,
): {
  readonly open: ListPart | null;
  readonly onOpen: (part: ListPart) => void;
  readonly category: ConnectorCategory;
  readonly onCategory: (category: ConnectorCategory) => void;
  readonly yours: number;
  readonly toAdd: number;
} {
  const [followed, setFollowed] = useState(UNREAD_LIST);
  const [category, setCategory] = useState<ConnectorCategory>(null);
  const rows = entries.flatMap(({ key, row }) =>
    row === null ? [] : [{ key, attempt: row.attempt }],
  );
  const open = followContents(followed, {
    read: offersServices,
    rows: new Set(rows.map(({ key }) => key)),
    attempts: new Map(
      rows.flatMap(({ key, attempt }) =>
        attempt === null ? [] : [[key, attempt] as const],
      ),
    ),
    saved,
  });
  if (open !== followed) {
    setFollowed(open);
    // The tile a Connect ended into must be in sight. One that was removed
    // leaves the chosen category alone.
    const hidesTile = entries.some(
      (entry) =>
        entry.row === null &&
        entry.category !== category &&
        followed.contents.attempts.has(entry.key),
    );
    if (followed.part === "yours" && open.part === "add" && hidesTile)
      setCategory(null);
  }
  return {
    open: open.part,
    onOpen: (part) => setFollowed(pressPart(open, part)),
    category,
    onCategory: setCategory,
    yours: rows.length,
    toAdd: offersServices ? entries.length - rows.length : 0,
  };
}

function ServiceTiles(props: {
  readonly tiles: readonly Entry[];
  readonly held: boolean;
  readonly onSearch: (value: string) => void;
}): ReactNode {
  return props.tiles
    .toSorted(
      (first, second) => serviceIndex(first.key) - serviceIndex(second.key),
    )
    .map(({ key, name, connect }) => (
      <ConnectorTile
        key={key}
        connector={key}
        name={name}
        held={props.held}
        onPress={
          connect === null
            ? null
            : (tile) => {
                // Its row must be in sight, whatever was searched for. Where
                // a key is asked for first there is no row yet, and
                // cancelling goes back to this tile.
                if (key !== "square") props.onSearch("");
                connect(tile);
              }
        }
      />
    ));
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
      connecting={row.attempt !== null && row.attempt !== "failed"}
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
        attempt: "adding",
        connected: false,
        content: <AddingConnector name={name} catalogueId={catalogueId} />,
      },
    };
  if (shown !== null) {
    const identity = { view: shown, title: name, catalogueId };
    return {
      ...entry,
      row: {
        rank: NEEDS_THE_PERSON,
        attempt: attemptPhase(shown),
        connected,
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
      attempt: null,
      connected,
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
  return {
    key: GITHUB,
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
            attempt: attempt === null ? null : attemptPhase(attempt),
            connected,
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

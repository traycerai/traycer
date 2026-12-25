import {
  Fragment,
  useEffect,
  useEffectEvent,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { subscribeConnectorReveal } from "@/stores/settings/connectors-page-store";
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
import {
  webhookUsageBots,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import {
  acknowledgeSettingsOpenIntent,
  useSettingsOpenIntent,
} from "@/stores/tabs/settings-open-intent-store";
import { WEBHOOK_SERVICE } from "./bot-service";
import { BotServiceRow, BotServiceTile } from "./bot-service-entry";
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
import {
  onlySharedTeams,
  ownTeamsConnection,
  type TeamsRowConnection,
} from "./teams-connection-model";
import { TeamsConnectionRow } from "./teams-connection-row";
import type { TeamsListing } from "./use-teams-listing";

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
  /** A tile of its own. Null for one that a press connects. */
  readonly tile: ReactNode;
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
  const webhook = useWebhookBots(page.usage);
  /** `asked` while Settings was opened at Webhook and its bots aren't counted. */
  const [webhookPicker, setWebhookPicker] = useState<
    "closed" | "asked" | "open"
  >("closed");
  useWebhookAsked(() => {
    props.onSearch(WEBHOOK_SERVICE.id);
    setWebhookPicker("asked");
  });
  if (webhookPicker === "asked") {
    if (search !== WEBHOOK_SERVICE.id) setWebhookPicker("closed");
    else if (webhook.settled) setWebhookPicker("open");
  }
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
    webhookEntry(webhook.bots, page, {
      picking: webhookPicker === "open",
      onPicking: (picking) => setWebhookPicker(picking ? "open" : "closed"),
    }),
  ].filter((entry) => entry !== null);
  const fresh = entries.flatMap(({ key, row }) =>
    row?.attempted === true && !touched.includes(key) ? [key] : [],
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
            .map(({ key, name, connect, tile }) =>
              tile === null ? (
                <ConnectorTile
                  key={key}
                  connector={key}
                  name={name}
                  held={page.held}
                  onPress={
                    connect === null
                      ? null
                      : (pressed) => {
                          // Its row must be in sight, whatever was searched for.
                          props.onSearch("");
                          connect(pressed);
                        }
                  }
                />
              ) : (
                <Fragment key={key}>{tile}</Fragment>
              ),
            )}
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

/**
 * The bots that have a webhook, as last read, so a reread moves nothing.
 * `settled` once the first read has answered or failed: until then a bot that
 * has one may still turn its tile into a row.
 */
function useWebhookBots(usage: ConnectorUsageRead): {
  readonly bots: readonly ConnectorUsageBot[];
  readonly settled: boolean;
} {
  const [known, setKnown] = useState<readonly ConnectorUsageBot[]>([]);
  const [settled, setSettled] = useState(false);
  // Nothing is asked before the person's sign-in is ready.
  const { ready } = useBotConnectorViewer();
  const read = usage === "loading" ? null : webhookUsageBots(usage);
  if (read !== null && read !== known) setKnown(read);
  if (ready && usage !== "loading" && !settled) setSettled(true);
  return { bots: read ?? known, settled };
}

/** Runs `show` once for each time Settings is opened at Webhook. */
function useWebhookAsked(show: () => void): void {
  const intent = useSettingsOpenIntent("mcp-servers");
  const asked = intent?.tab === WEBHOOK_SERVICE.id ? intent.id : null;
  const onAsked = useEffectEvent(show);
  useEffect(() => {
    if (asked === null) return;
    onAsked();
    acknowledgeSettingsOpenIntent(asked);
  }, [asked]);
}

function webhookEntry(
  bots: readonly ConnectorUsageBot[],
  page: ConnectorListPage,
  picker: {
    readonly picking: boolean;
    readonly onPicking: (picking: boolean) => void;
  },
): Entry {
  const { id, name } = WEBHOOK_SERVICE;
  const category = serviceCategory(id);
  const shared = {
    ...picker,
    service: WEBHOOK_SERVICE,
    held: page.held,
    canEdit: page.canEdit && page.environmentId !== null,
  };
  return {
    key: id,
    name,
    category,
    words: [name, category ?? ""],
    connect: null,
    tile: <BotServiceTile {...shared} />,
    row:
      bots.length === 0 || page.environmentId === null
        ? null
        : {
            rank: SETTLED,
            connecting: false,
            connected: true,
            attempted: false,
            content: (
              <BotServiceRow
                {...shared}
                usedBy={{
                  environmentId: page.environmentId,
                  installKey: null,
                  connectedBy: null,
                  bots,
                  more: 0,
                }}
              />
            ),
          },
  };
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

/** Teams as its bots' own apps have it, whatever the shared app's row says. */
interface OwnTeams {
  readonly teams: TeamsListing;
  readonly connection: TeamsRowConnection;
}

function ownTeams(
  { key }: ConnectorListing,
  { teams }: ConnectorListPage,
): OwnTeams | null {
  const connection = ownTeamsConnection(teams, key);
  return teams === null || connection === null ? null : { teams, connection };
}

/** The row offers no Connect whose failure it would have to show. */
function nothingToConnect(
  listing: ConnectorListing,
  { teams }: ConnectorListPage,
  own: OwnTeams | null,
  connected: boolean,
): boolean {
  return own === null
    ? connected && !onlySharedTeams(teams, listing)
    : worksWithoutSignIn(own.connection);
}

function listingEntry(
  listing: ConnectorListing,
  page: ConnectorListPage,
  now: { readonly attempt: ReturnView | null; readonly adding: boolean },
): Entry {
  const { key, name, catalogueId, standing } = listing;
  const own = ownTeams(listing, page);
  // One whose approval ended still asks for something: what its Reconnect
  // came to has to show.
  const connected =
    own === null
      ? standing === "connected" && !connectorApprovalEnded(listing.service)
      : own.connection.state === "connected";
  const { attempt } = now;
  const failed = attempt?.state.kind === "failed";
  const slack = slackStanding(listing, page.slack);
  const settled = nothingToConnect(listing, page, own, connected);
  const shown =
    failed && standsWithoutAttempt(attempt, settled, slack) ? null : attempt;
  const entry = {
    key,
    name,
    category: serviceCategory(catalogueId),
    words: listing.words,
    connect:
      page.canEdit && page.environmentId !== null && !listing.blocked
        ? (opener: HTMLElement) => page.onPress(listing, opener)
        : null,
    tile: null,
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
          <ConnectorAttempt
            {...identity}
            onCopyRequest={
              key === "teams" ? (page.teams?.connect.copyRequest ?? null) : null
            }
          />
        ),
      },
    };
  }
  if (own !== null)
    return {
      ...entry,
      words: [...entry.words, ...teamsWords(own.connection)],
      row: {
        rank: teamsRank(own.connection),
        connecting: false,
        connected,
        attempted: false,
        content: <TeamsConnectionRow listing={listing} page={page} {...own} />,
      },
    };
  return { ...entry, row: settledRow(listing, page, slack, connected) };
}

/** Null where nothing is connected or asked for: the connector is a tile. */
function settledRow(
  listing: ConnectorListing,
  page: ConnectorListPage,
  slack: SlackStanding,
  connected: boolean,
): EntryRowState | null {
  const { standing } = listing;
  if (standing === "absent" && !slackHasRow(slack)) return null;
  const wait = connectorApprovalWait(listing.service);
  if (standing === "approval" && wait !== null) {
    const approved = wait.phase === "approved";
    return {
      rank: NEEDS_THE_PERSON,
      // The admin's yes lights the row up, as a finished connection does.
      connecting: !approved,
      connected: approved,
      attempted: false,
      content: (
        <ConnectorApprovalRow listing={listing} page={page} wait={wait} />
      ),
    };
  }
  return {
    rank: standingRank(listing, slack),
    connecting: false,
    connected,
    attempted: false,
    content: <SettledConnector listing={listing} page={page} />,
  };
}

/** Whether a failed attempt has nothing to add to how its connector stands. */
function standsWithoutAttempt(
  attempt: ReturnView,
  settled: boolean,
  slack: SlackStanding,
): boolean {
  // It took nothing from a connector that is still connected.
  if (settled) return !slack.connectAgain;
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

function worksWithoutSignIn(connection: TeamsRowConnection): boolean {
  return connection.state === "connected" && connection.signIn === null;
}

function teamsRank(connection: TeamsRowConnection): number {
  return worksWithoutSignIn(connection) ? SETTLED : NEEDS_THE_PERSON;
}

/** The organization is found by its name while the row shows it. */
function teamsWords(connection: TeamsRowConnection): readonly string[] {
  return connection.state === "connected" && connection.organization !== null
    ? [connection.organization]
    : [];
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
    tile: null,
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

import { supports } from "./scoped-items";
import { canAddHere, singleEnvironment } from "./scoped-connector-intent";
import { ConnectorScope, ScopedInstallation } from "./scoped-connector-context";
import { Connector, AvailableConnector } from "./scoped-connectors";
import {
  Fragment,
  use,
  useEffect,
  useEffectEvent,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  connectorAnchor,
  subscribeConnectorReveal,
} from "@/stores/settings/connectors-page-store";
import {
  useSettingsSearchStore,
  type SettingsRevealRequest,
} from "@/stores/settings/settings-search-store";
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
import type { ConnectorServicesResult } from "@/hooks/environment/use-connector-services";
import {
  webhookUsageBots,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { useGithubEnvironment } from "@/stores/settings/github-accounts-store";
import {
  acknowledgeSettingsOpenIntent,
  useSettingsOpenIntent,
} from "@/stores/tabs/settings-open-intent-store";
import { connectorSuggestion } from "./connector-search";
import { WEBHOOK_SERVICE } from "./bot-service";
import { BotServiceRow, BotServiceTile } from "./bot-service-entry";
import {
  connectorApprovalEnded,
  needsSentryFileApproval,
  connectorApprovalWait,
} from "./connector-approval";
import { RecentConnection } from "./recent-connection";
import { ConnectorApprovalRow } from "./connector-approval-row";
import { ConnectorAttempt, ConnectorAttemptFailed } from "./connector-attempt";
import { attemptPhase } from "./connector-attempt-status";
import {
  connectorConfigured,
  connectorSwitchedOff,
  githubToolsAlone,
  matchesSearch,
  repairedBots,
  slackStanding,
  usageForRow,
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
  followContents,
  pressPart,
  UNREAD_LIST,
  type ListAttempt,
  type ListPart,
  type OpenPart,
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
import { jiraBotsOf } from "./connector-selection";
import {
  SettledConnector,
  type ConnectorListPage,
  type ConnectorRowPage,
} from "./connector-settled-row";
import { useLastUsage } from "./use-row-panel";
import { GithubListRow } from "./github-list-row";
import { useDiscordListing } from "./use-discord-listing";
import {
  githubChoiceMatches,
  githubConnectedFor,
  type GithubChoice,
} from "./connector-selection";
import {
  onlySharedTeams,
  ownTeamsConnection,
  teamsAwaited,
  type TeamsRowConnection,
} from "./teams-connection-model";
import { TeamsConnectionRow } from "./teams-connection-row";
import type { TeamsListing, TeamsListingRead } from "./use-teams-listing";
import { TelegramListRow, TelegramTile } from "./telegram-list-row";
import {
  useTelegramListing,
  type TelegramListing,
} from "./use-telegram-listing";

const NO_RETURNS: readonly ReturnView[] = [];
const GITHUB = "github";
const TELEGRAM = "telegram";

/** What the list knows of GitHub, which has a line for each of its accounts. */
export interface GithubListing {
  readonly connection: GithubConnection;
  readonly hasService: boolean;
  readonly managed: readonly ConfigurationConnectorServer[];
  readonly legacy: readonly ConfigurationConnectorServer[];
  /** The account that was connected from this page, until its row lit up. */
  readonly justConnected: GithubChoice | null;
  readonly onLit: () => void;
}

interface EntryRowState {
  /** What needs the person comes first. */
  readonly rank: number;
  /** Null while it is not being connected. */
  readonly attempt: ListAttempt | null;
  /** It waits for the service's own admin, and lights up at their yes. */
  readonly awaitsAdmin: boolean;
  readonly connected: boolean;
  /** Set for as long as the row lights up for what was just connected. */
  readonly onLit: (() => void) | null;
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
  /** A tile of its own. Null for one that a press connects. */
  readonly tile: ReactNode;
}

/** An attempt that stands so has nothing on its way. */
const CONNECTS_NOTHING: ReadonlySet<ListAttempt> = new Set<ListAttempt>([
  "failed",
  "accounts",
]);

const NEEDS_THE_PERSON = 0;
const NEEDS_A_LOGIN = 1;
const SETTLED = 2;

function canConnectHere({
  ctx,
  inventory,
  row,
}: React.ComponentProps<typeof AvailableConnector>) {
  if (
    !ctx.writable ||
    !supports(ctx, "scoped.connector.changeScope") ||
    !ctx.home.capabilities.includes("shareInto") ||
    !canAddHere(inventory, row, ctx.home.id)
  )
    return false;
  return (
    !singleEnvironment(inventory, row.provider) &&
    (row.scope === "includingFuture" ||
      ctx.homes.some(
        (home) =>
          home.id === row.originEnvironmentId &&
          home.capabilities.includes("shareFrom"),
      ))
  );
}

function standaloneEntry(
  props: React.ComponentProps<typeof AvailableConnector>,
  id: string,
  usage: ConnectorUsageRead,
): Entry {
  const { provider, name, installationId, accountLabel } = props.row;
  const available = props.row.available === true;
  return {
    name,
    connector: provider,
    key: "installation:" + installationId,
    category: null,
    words: [name, provider, accountLabel ?? ""],
    connect: null,
    tile: null,
    row: {
      rank: SETTLED,
      connected: available,
      attempt: null,
      awaitsAdmin: false,
      onLit: null,
      content: available ? (
        <Connector key={id} {...props} heading usage={usage} />
      ) : (
        <AvailableConnector key={id} {...props} />
      ),
    },
  };
}

function installationMatch(
  { ctx, inventory, row }: React.ComponentProps<typeof AvailableConnector>,
  listings: readonly ConnectorListing[],
) {
  const { installationId, provider } = row;
  const listing = listings.find(
    (item) =>
      item.server?.serverId === installationId ||
      item.service?.actionSnapshot.install?.installKey === installationId ||
      item.service?.tools?.serverId === installationId,
  );
  // A provider can represent multiple accounts. Only join one exact
  // installation, so that editing a custom server keeps its own target.
  const match =
    listing !== undefined ||
    (provider !== "custom" &&
      row.originEnvironmentId === ctx.home.id &&
      inventory.installations.filter((item) => item.provider === provider)
        .length === 1);
  return { listing, match };
}

function findLocalEntry(
  entries: readonly Entry[],
  provider: string,
  match: boolean,
  listing: ConnectorListing | undefined,
) {
  const key = listing?.key ?? provider;
  const index = entries.findIndex((entry) => entry.key === key);
  const existing = index < 0 ? undefined : entries[index];
  const current = existing?.row;
  return {
    index,
    existing,
    current,
    replace: listing !== undefined || (!current && match),
  };
}

function scopedEntries(
  local: Entry[],
  scope: React.ContextType<typeof ConnectorScope>,
  listings: readonly ConnectorListing[],
  page: ConnectorListPage,
): Entry[] {
  if (!scope) return local;
  const { ctx, inventory } = scope;
  const entries = [...local];
  for (const row of inventory.installations) {
    const { installationId, provider, accountLabel, name } = row;
    const usage = provider === "github" ? page.githubUsage : page.usage;
    const props = { ctx, inventory, row };
    const { listing, match } = installationMatch(props, listings);
    const { index, existing, current, replace } = findLocalEntry(
      entries,
      provider,
      match,
      listing,
    );
    const available = row.available === true;
    const id = JSON.stringify([
      installationId,
      row.installationGeneration,
      row.scopeGeneration,
    ]);
    if (match && existing && current && available) {
      entries[index] = {
        ...existing,
        words: [...existing.words, name, accountLabel ?? ""],
        row: {
          ...current,
          content: (
            <>
              <ScopedInstallation value>{current.content}</ScopedInstallation>
              <Connector key={id} {...props} heading={false} usage={usage} />
            </>
          ),
        },
      };
      continue;
    }
    if (!available && !canConnectHere(props)) {
      if (listing && current) entries.splice(index, 1);
      continue;
    }
    const entry = standaloneEntry(props, id, usage);
    if (existing && replace) entries[index] = entry;
    else entries.push(entry);
  }
  return entries;
}

export function EnvironmentConnectorList(props: {
  readonly page: ConnectorListPage;
  readonly services: ConnectorServicesResult;
  readonly listings: readonly ConnectorListing[];
  readonly github: GithubListing;
  /** A service that is added without a browser trip, while it is added. */
  readonly addingKey: string | null;
  /** False when the services couldn't be read, so none can be offered. */
  readonly offersServices: boolean;
  /** Teams is left out of the listings until its connection is read. */
  readonly teams: TeamsListingRead | null;
  /** Atlassian can still turn out to be a row, for a bot on its way into Jira. */
  readonly jiraAwaited: boolean;
  /** How many connectors the page's own forms have saved. */
  readonly saved: number;
  readonly search: string;
  readonly onSuggest: (name: string) => void;
  readonly onSearch: (value: string) => void;
  /** Null where the person can't change connectors. */
  readonly onAddCustom: AddCustom | null;
}): ReactNode {
  const { page, search } = props;
  const { environmentId } = page;
  const servers = useDiscordListing(page, props.services);
  const discord: DiscordShown = props.listings.some(
    ({ key }) => key === DISCORD,
  )
    ? servers
    : { kind: "ordinary" };
  const returns = useSyncExternalStore(subscribeReturns, () =>
    environmentId === null ? NO_RETURNS : environmentReturns(environmentId),
  );
  const searched = search.trim() !== "";
  const telegram = useTelegramListing(environmentId);
  const webhook = useWebhookBots(page.usage, page.usageRefused);
  const usage = useLastUsage(page.usage);
  const webhookPicker = useWebhookPicker(
    webhook.settled,
    search,
    props.onSearch,
  );
  const github = useGithubUnderWay(props.github, page, returns);
  const scope = use(ConnectorScope);
  const local = [
    githubEntry(props.github, page, github.attempt),
    ...props.listings.flatMap((listing) =>
      discord.kind !== "ordinary" && listing.key === DISCORD
        ? discordEntries(listing, discord, page)
        : listingEntry(listing, page, {
            attempt: page.canEdit
              ? listingAttempt(listing, environmentId, returns)
              : null,
            adding: props.addingKey === listing.key,
            usage,
          }),
    ),
    telegramEntry(telegram, page, () => props.onSearch("")),
    webhookEntry(webhook.bots, page, webhookPicker),
  ].filter((entry) => entry !== null);
  const entries = scopedEntries(local, scope, props.listings, page);
  const touched = useTouchedConnectors(entries);
  const { open, onOpen, category, onCategory, yours, toAdd } = useListParts(
    entries,
    {
      read: listRead(
        props.offersServices,
        ownListsRead(
          webhook.settled && telegram.settled && !props.jiraAwaited,
          discord,
          props.teams,
        ),
        entries,
      ),
      offersServices: props.offersServices,
    },
    props.saved,
    github.returns,
  );
  const { found, empty } = searched
    ? searchConnectors(search, entries, props, discord)
    : { found: entries, empty: false };
  const rows = sortedRows(found, touched);
  const tiles = visibleTiles(found, props.offersServices, searched, category);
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
                <EntryRow key={row.key} connector={row.connector} row={row} />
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
      {empty ? (
        <NoConnectorMatches
          search={search.trim()}
          suggestion={connectorSuggestion(search, entries)}
          onSuggest={props.onSuggest}
          onAddCustom={props.onAddCustom}
        />
      ) : null}
      <UnseenRows entries={entries} found={found} of={touched} />
      {page.canEdit ? (
        <DiscordPicker discord={discord} held={page.held} />
      ) : null}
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
  const kept = new Set(props.of);
  return props.entries.map(({ key, connector, row, tile }) =>
    // A service with a tile of its own starts its setup when its row is drawn,
    // which out of sight would open a window over the list.
    row === null ||
    tile !== null ||
    shown.has(key) ||
    !kept.has(connector) ? null : (
      <div key={key} hidden data-connector={connector}>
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
  services: { readonly read: boolean; readonly offersServices: boolean },
  saved: number,
  returns: number,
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
  useEffect(() => subscribeConnectorReveal(() => setCategory(null)), []);
  const rows = entries.flatMap(({ key, row }) =>
    row === null ? [] : [{ key, attempt: row.attempt }],
  );
  const open = followContents(followed, {
    read: services.read,
    rows: new Set(rows.map(({ key }) => key)),
    attempts: new Map(
      rows.flatMap(({ key, attempt }) =>
        attempt === null ? [] : [[key, attempt] as const],
      ),
    ),
    saved,
    returns,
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
  useRevealedPart(open, setFollowed, entries);
  return {
    open: open.part,
    onOpen: (part) => setFollowed(pressPart(open, part)),
    category,
    onCategory: setCategory,
    yours: rows.length,
    toAdd: services.offersServices ? entries.length - rows.length : 0,
  };
}

/** Opens the part that holds a connector Settings asks to show. */
function useRevealedPart(
  open: OpenPart,
  onOpen: (next: OpenPart) => void,
  entries: readonly Entry[],
): void {
  const reveal = useSettingsSearchStore((state) => state.pendingReveal);
  const [shown, setShown] = useState<SettingsRevealRequest | null>(null);
  if (reveal === null || reveal === shown || open.part === null) return;
  const entry = entries.find(
    ({ connector }) =>
      reveal.section === "mcp-servers" &&
      reveal.anchor === connectorAnchor(connector),
  );
  if (entry === undefined) return;
  setShown(reveal);
  onOpen(pressPart(open, entry.row === null ? "add" : "yours"));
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
    .map(({ key, name, connect, tile }) =>
      tile === null ? (
        <ConnectorTile
          key={key}
          connector={key}
          name={name}
          held={props.held}
          onPress={
            connect === null
              ? null
              : (pressed) => {
                  // Its row must be in sight, whatever was searched for. Where
                  // a key or a bot is asked for first there is no row yet, and
                  // cancelling goes back to this tile.
                  if (key !== "square" && key !== DISCORD) props.onSearch("");
                  connect(pressed);
                }
          }
        />
      ) : (
        <Fragment key={key}>{tile}</Fragment>
      ),
    );
}

/** GitHub by itself, for a page that couldn't read the other connectors. */
export function GithubAlone(props: {
  readonly page: ConnectorRowPage;
  readonly github: GithubListing;
}): ReactNode {
  const { connection } = props.github;
  const entry = githubEntry(
    props.github,
    props.page,
    githubAttempt(connection, connection.connects, false),
  );
  // Unread accounts have nothing to say beside the read that failed.
  if (entry === null || connection.row === undefined) return null;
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
      connecting={
        row.awaitsAdmin ||
        (row.attempt !== null && !CONNECTS_NOTHING.has(row.attempt))
      }
      connected={row.connected}
      onLit={row.onLit}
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
function useWebhookBots(
  usage: ConnectorUsageRead,
  refused: boolean,
): {
  readonly bots: readonly ConnectorUsageBot[];
  readonly settled: boolean;
} {
  const [known, setKnown] = useState<readonly ConnectorUsageBot[]>([]);
  const [settled, setSettled] = useState(false);
  // Nothing is asked before the person's sign-in is ready.
  const { ready } = useBotConnectorViewer();
  const read = usage === "loading" ? null : webhookUsageBots(usage);
  if (refused && known.length > 0) setKnown([]);
  if (read !== null && read !== known) setKnown(read);
  if (ready && usage !== "loading" && !settled) setSettled(true);
  return { bots: read ?? known, settled };
}

/** The connectors this visit has connected or tried to, the latest first. */
function useTouchedConnectors(entries: readonly Entry[]): readonly string[] {
  const [touched, setTouched] = useState<readonly string[]>([]);
  const known = new Set(touched);
  const fresh = entries.flatMap(({ connector, row }) =>
    row !== null && row.attempt !== null && !known.has(connector)
      ? [connector]
      : [],
  );
  if (fresh.length > 0) setTouched([...fresh, ...touched]);
  return touched;
}

/**
 * Whether what says if there is a webhook, a bot in Telegram, a Discord server
 * or a Teams connection has answered, or Teams' read has failed.
 */
function ownListsRead(
  botsRead: boolean,
  discord: DiscordShown,
  teams: TeamsListingRead | null,
): boolean {
  return (
    botsRead &&
    (discord.kind !== "servers" || discord.listing.answered) &&
    (teams === null || !teamsAwaited(teams))
  );
}

function DiscordPicker(props: {
  readonly discord: DiscordShown;
  readonly held: boolean;
}): ReactNode {
  const { discord, held } = props;
  return discord.kind === "servers" ? (
    <DiscordBotPicker
      picker={discord.listing.picker}
      locked={held || discord.listing.busy}
    />
  ) : null;
}

/**
 * A webhook, Telegram, a Discord server or Teams may be the one connector of
 * one's own, so with none yet the list counts as read only once `ownListsRead`
 * says they are.
 */
function listRead(
  offersServices: boolean,
  ownRead: boolean,
  entries: readonly Entry[],
): boolean {
  return offersServices && (ownRead || entries.some(({ row }) => row !== null));
}

/** Server names come from Discord, organization names from Teams. */
function searchConnectors(
  search: string,
  entries: readonly Entry[],
  {
    offersServices,
    teams,
  }: {
    readonly offersServices: boolean;
    readonly teams: TeamsListingRead | null;
  },
  discord: DiscordShown,
) {
  const found = entries.filter((entry) => matchesSearch(search, entry.words));
  if (found.length || !offersServices || teams?.connection === "unread")
    return { found, empty: false };
  // A server's name won't match the failed row. Keep its Retry available.
  if (discord.kind === "unread")
    return {
      found: entries.filter((entry) => entry.connector === DISCORD),
      empty: false,
    };
  return {
    found,
    empty: discord.kind === "ordinary" || discord.listing.answered,
  };
}

function visibleTiles(
  found: readonly Entry[],
  offersServices: boolean,
  searched: boolean,
  category: ConnectorCategory,
): readonly Entry[] {
  if (!offersServices) return [];
  return found.filter(
    (entry) =>
      entry.row === null &&
      (searched || category === null || entry.category === category),
  );
}

function sortedRows(
  found: readonly Entry[],
  touched: readonly string[],
): readonly (Pick<Entry, "key" | "connector"> & EntryRowState)[] {
  const first = new Set(touched);
  const place = new Map(
    [
      ...touched,
      ...CONNECTOR_LIST_SERVICES.map(({ id }) => id).filter(
        (id) => !first.has(id),
      ),
    ].map((key, index) => [key, index]),
  );
  return found
    .flatMap(({ key, connector, row }) =>
      row === null ? [] : [{ key, connector, ...row }],
    )
    .sort(
      (one, other) =>
        one.rank - other.rank ||
        (place.get(one.connector) ?? place.size) -
          (place.get(other.connector) ?? place.size),
    );
}

/** Whether the Webhook bot picker is open, including after an app link asked for it. */
function useWebhookPicker(
  settled: boolean,
  search: string,
  onSearch: (value: string) => void,
): {
  readonly picking: boolean;
  readonly onPicking: (picking: boolean) => void;
} {
  /** `asked` while Settings was opened at Webhook and its bots aren't counted. */
  const [picker, setPicker] = useState<"closed" | "asked" | "open">("closed");
  useWebhookAsked(() => {
    onSearch(WEBHOOK_SERVICE.id);
    setPicker("asked");
  });
  if (picker === "asked") {
    if (search !== WEBHOOK_SERVICE.id) setPicker("closed");
    else if (settled) setPicker("open");
  }
  return {
    picking: picker === "open",
    onPicking: (picking) => setPicker(picking ? "open" : "closed"),
  };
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
    environmentId: page.environmentId,
    held: page.held,
    canEdit: page.canEdit && page.environmentId !== null,
  };
  return {
    key: id,
    connector: id,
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
            attempt: null,
            connected: true,
            onLit: null,
            awaitsAdmin: false,
            content: (
              <BotServiceRow
                {...shared}
                usedBy={{
                  environmentId: page.environmentId,
                  installKey: null,
                  connectedBy: null,
                  connected: true,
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

function tilePress(
  listing: ConnectorListing,
  page: ConnectorListPage,
): Entry["connect"] {
  if (!page.canEdit || page.environmentId === null) return null;
  if (jiraBotsOf(listing.service) !== undefined)
    return (opener) => page.onAddJiraBot(listing, opener, null);
  return listing.blocked ? null : (opener) => page.onPress(listing, opener);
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
  now: {
    readonly attempt: ReturnView | null;
    readonly adding: boolean;
    readonly usage: ConnectorUsageRead;
  },
): Entry {
  const { key, name, catalogueId, standing } = listing;
  const own = ownTeams(listing, page);
  // One whose approval ended still asks for something: what its Reconnect
  // came to has to show.
  const connected =
    own === null
      ? standing === "connected" &&
        !connectorApprovalEnded(listing.service) &&
        !needsSentryFileApproval(listing.service)
      : own.connection.state === "connected";
  const { attempt } = now;
  const failed = attempt?.state.kind === "failed";
  const slack = slackStanding(listing, page.slack);
  const settled = nothingToConnect(listing, page, own, connected);
  const shown =
    failed && standsWithoutAttempt(attempt, { settled, standing }, slack)
      ? null
      : attempt;
  const entry = {
    key,
    connector: key,
    name,
    category: serviceCategory(catalogueId),
    words: listing.words,
    connect: tilePress(listing, page),
    tile: null,
  };
  if (now.adding)
    return {
      ...entry,
      row: {
        rank: NEEDS_THE_PERSON,
        attempt: "adding",
        awaitsAdmin: false,
        connected: false,
        onLit: null,
        content: <AddingConnector name={name} catalogueId={catalogueId} />,
      },
    };
  if (shown !== null) {
    const identity = {
      view: shown,
      title: name,
      catalogueId,
      bots: repairedBots(listing.service, now.usage),
    };
    return {
      ...entry,
      row: {
        rank: NEEDS_THE_PERSON,
        attempt: attemptPhase(shown),
        awaitsAdmin: false,
        connected,
        onLit: null,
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
        attempt: null,
        awaitsAdmin: false,
        connected,
        onLit: null,
        content: <TeamsConnectionRow listing={listing} page={page} {...own} />,
      },
    };
  return {
    ...entry,
    row: settledRow(listing, page, slack, {
      connected,
      usage: usageForRow(listing.service, page.usage, now.usage),
    }),
  };
}

/** Null where nothing is connected or asked for: the connector is a tile. */
function settledRow(
  listing: ConnectorListing,
  page: ConnectorListPage,
  slack: SlackStanding,
  now: { readonly connected: boolean; readonly usage: ConnectorUsageRead },
): EntryRowState | null {
  const { standing } = listing;
  if (standing === "absent" && !slackHasRow(slack)) return null;
  const wait = connectorApprovalWait(listing.service);
  if (standing === "approval" && wait !== null) {
    const approved = wait.phase === "approved";
    return {
      rank: NEEDS_THE_PERSON,
      // The admin's yes lights the row up, as a finished connection does.
      attempt: null,
      awaitsAdmin: !approved,
      connected: approved,
      onLit: null,
      content: (
        <ConnectorApprovalRow listing={listing} page={page} wait={wait} />
      ),
    };
  }
  return {
    rank: standingRank(listing, slack),
    attempt: null,
    awaitsAdmin: false,
    connected: now.connected,
    onLit: null,
    content: (
      <>
        <SettledConnector listing={listing} page={page} usage={now.usage} />
        {now.connected && listing.service && page.environmentId ? (
          <RecentConnection
            service={listing.service}
            environmentId={page.environmentId}
          />
        ) : null}
      </>
    ),
  };
}

/** Discord's servers, or its tile while there are none. */
function discordEntries(
  listing: ConnectorListing,
  discord: Exclude<DiscordShown, { readonly kind: "ordinary" }>,
  page: ConnectorListPage,
): readonly Entry[] {
  const shared = {
    connector: DISCORD,
    name: listing.name,
    category: serviceCategory(DISCORD),
    words: listing.words,
    connect: null,
    tile: null,
  };
  if (discord.kind === "unread")
    return [
      {
        ...shared,
        key: DISCORD,
        row: {
          rank: SETTLED,
          attempt: null,
          awaitsAdmin: false,
          connected: false,
          onLit: null,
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
  return rows.map(({ key, serverName, needsThePerson, ...row }) => ({
    ...shared,
    key,
    words: serverName === null ? listing.words : [...listing.words, serverName],
    row: {
      ...row,
      onLit: null,
      rank: needsThePerson ? NEEDS_THE_PERSON : SETTLED,
    },
  }));
}

/** Whether a failed attempt has nothing to add to how its connector stands. */
function standsWithoutAttempt(
  attempt: ReturnView,
  now: Pick<ConnectorListing, "standing"> & { readonly settled: boolean },
  slack: SlackStanding,
): boolean {
  // It took nothing from a connector that is still connected.
  if (now.settled || now.standing === "stopped") return !slack.connectAgain;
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
    standing === "ended" ||
    standing === "stopped" ||
    standing === "bot-waits" ||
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

/** What of GitHub's is being connected here, or just failed to. */
function githubAttempt(
  { attempt, listOpen }: Pick<GithubConnection, "attempt" | "listOpen">,
  connects: GithubConnection["connects"],
  takingOver: boolean,
): ListAttempt | null {
  if (attempt !== null) return attemptPhase(attempt);
  if (takingOver || connects.some(({ code }) => code === null))
    return "connecting";
  if (listOpen) return "accounts";
  return connects.length > 0 ? "failed" : null;
}

/**
 * The same, and how often the person came back from GitHub, read past its row:
 * a read of the row that fails must not look like an attempt that ended.
 */
function useGithubUnderWay(
  { connection }: GithubListing,
  page: ConnectorListPage,
  returns: readonly ReturnView[],
): { readonly attempt: ListAttempt | null; readonly returns: number } {
  const environmentId = page.canEdit ? page.environmentId : null;
  const now = useGithubEnvironment(environmentId);
  const accounts = connection.row?.github.accounts ?? [];
  const key =
    environmentId === null ? null : connectorKey(environmentId, GITHUB, null);
  const attempt = returns.find((view) => view.key === key) ?? null;
  return {
    attempt: githubAttempt(
      { attempt, listOpen: now.listOpen },
      now.connects.filter(
        (connect) => githubConnectedFor(accounts, connect) === null,
      ),
      now.takingOver,
    ),
    returns: now.returns,
  };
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
  { connection, managed, legacy }: GithubListing,
): readonly string[] {
  return [
    ...accounts.map((account) => account.accountLogin ?? ""),
    ...githubToolsAlone(connection, managed).map(
      (server) => server.managedGithub?.accountLogin ?? "",
    ),
    ...legacy.flatMap((server) => [server.name, connectorAddress(server)]),
  ];
}

/**
 * GitHub's row lights up for the account that was connected, and not for an
 * attempt that ends while others are connected already.
 */
function githubLitUp({
  connection: { row },
  justConnected,
  onLit,
}: GithubListing): EntryRowState["onLit"] {
  if (row === undefined || justConnected === null) return null;
  return githubChoiceMatches(row, justConnected) ? onLit : null;
}

function githubEntry(
  github: GithubListing,
  page: ConnectorRowPage,
  attempt: ListAttempt | null,
): Entry | null {
  const { connection, managed, legacy } = github;
  const { row } = connection;
  const accounts = row?.github.accounts ?? [];
  const alone = githubToolsAlone(connection, managed);
  const holds = accounts.length + alone.length + legacy.length > 0;
  if (!github.hasService && !holds && attempt === null) return null;
  const connected = githubConnected(accounts, github);
  const category = serviceCategory(GITHUB);
  return {
    key: GITHUB,
    connector: GITHUB,
    name: "GitHub",
    category,
    words: ["GitHub", category ?? "", ...githubWords(accounts, github)],
    connect: page.canEdit ? connection.connect : null,
    tile: null,
    // Accounts that couldn't be read are a line in the list, not an offer.
    row:
      holds || attempt !== null || row === undefined
        ? {
            rank:
              attempt !== null || (holds && !connected)
                ? NEEDS_THE_PERSON
                : SETTLED,
            attempt,
            awaitsAdmin: false,
            connected: false,
            onLit: githubLitUp(github),
            content: (
              <>
                <GithubListRow
                  page={page}
                  connection={connection}
                  managed={managed}
                  legacy={legacy}
                />
                {row && connection.scope ? (
                  <RecentConnection
                    service={row}
                    environmentId={connection.scope.environmentId}
                  />
                ) : null}
              </>
            ),
          }
        : null,
  };
}

/**
 * Telegram, where each bot is added by itself. Whoever may change a bot may add
 * it, so the right to change the environment's connectors has no say here.
 */
function telegramEntry(
  telegram: TelegramListing,
  page: ConnectorListPage,
  /** Its row must be in sight, whatever was searched for. */
  showAll: () => void,
): Entry | null {
  const { environmentId, held } = page;
  if (environmentId === null || !telegram.offered) return null;
  const { connected, setup } = telegram;
  const category = serviceCategory(TELEGRAM);
  const shared = { environmentId, telegram, held };
  return {
    key: TELEGRAM,
    connector: TELEGRAM,
    name: "Telegram",
    category,
    words: ["Telegram", category ?? ""],
    connect: null,
    tile: <TelegramTile {...shared} onPicked={showAll} />,
    row:
      setup === null && connected === 0
        ? null
        : {
            rank: setup === null ? SETTLED : NEEDS_THE_PERSON,
            // One that ends with no bot there goes back to its tile.
            attempt: setup === null ? null : "opening",
            awaitsAdmin: false,
            connected: connected > 0,
            onLit: null,
            content: <TelegramListRow {...shared} />,
          },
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

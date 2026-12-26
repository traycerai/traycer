import { useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ConnectorPlaceRow,
  ConnectorPlacesResponse,
} from "@traycer/protocol/environment/connector-places";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import { ChannelSubmenu } from "@/components/task-bots/bot-channels/channel-submenu";
import { JiraListening } from "@/components/task-bots/bot-channels/jira-listening";
import { ListeningLevelSelect } from "@/components/task-bots/bot-channels/listening/listening-level-select";
import {
  fullRowName,
  namedThread,
  placeGroup,
  threadPlace,
} from "@/components/task-bots/bot-channels/listening/listening-names";
import {
  ListeningReceiver,
  ListeningRow,
} from "@/components/task-bots/bot-channels/listening/listening-row";
import { listeningWords } from "@/components/task-bots/bot-channels/listening/listening-words";
import { BotEditorOverlay } from "@/components/task-bots/bot-editor-overlay";
import { BotKnownPeople } from "@/components/task-bots/bot-people/bot-known-people";
import { BotServiceAudience } from "@/components/task-bots/bot-people/bot-service-audience";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  useBotAllPlacesQuery,
  useBotSetPlacesQuery,
  type PlacesProvider,
} from "@/hooks/bot-connectors/use-bot-places";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useRefetchOnWindowFocus } from "@/hooks/use-refetch-on-window-focus";
import { cn } from "@/lib/utils";

interface PlacesProps {
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  /** One of the Discord servers the bot is in. Null: all of the service. */
  readonly installKey: string | null;
  /** Discord keeps messages that mention no bot from Traycer. */
  readonly mentionsOnly: boolean;
  readonly locked: boolean;
}

export interface BotListeningPanelProps extends PlacesProps {
  /** How many teams the bot is in. Null for a service without teams. */
  readonly teams: number | null;
  /** The row it hangs from; a phone's sheet needs none. */
  readonly anchor: HTMLElement | null;
  /** The bot by its name and its account there, for a service that shows them. */
  readonly about?: ListeningBot;
  /**
   * The service's own settings, between what the bot hears and who can message
   * it. A service without any leads with the people.
   */
  readonly settings?: ReactNode;
  readonly onClose: () => void;
}

interface ListeningBot {
  readonly name: string;
  readonly handle: string;
}

/** The control that led here left with its view, so focus moves on. */
function focusOnMount(node: HTMLElement | null): void {
  node?.focus();
}

function PanelTitle(props: {
  readonly provider: PlacesProvider;
  readonly marked: boolean;
  /** The bot's account, on a line under the service. */
  readonly handle: string | null;
}): ReactNode {
  const { provider, marked, handle } = props;
  return (
    <span className="flex min-w-0 items-center gap-2 text-ui-sm font-medium text-foreground">
      {marked ? (
        <span aria-hidden className="contents">
          <ConnectorMarkImage
            id={provider}
            className={handle === null ? "size-3.5" : "size-5"}
            fallback={null}
          />
        </span>
      ) : null}
      <span className="flex min-w-0 flex-col">
        <span className="truncate">{listeningWords(provider).title}</span>
        {handle === null ? null : (
          <span className="truncate font-normal text-muted-foreground">
            {handle}
          </span>
        )}
      </span>
    </span>
  );
}

/**
 * Who can message the bot in one service and what it hears there: the places
 * somebody set, then every place and thread behind the count under them.
 */
export function BotListeningPanel(props: BotListeningPanelProps): ReactNode {
  const { teams, anchor, onClose, about, settings, ...places } = props;
  const { bot, provider, locked } = places;
  const phone = useBotEditorSheet();
  const [view, setView] = useState<"opened" | "all" | "returned">("opened");
  // Jira draws a body of its own.
  const jira = provider === "jira";
  const name = listeningWords(provider).title;
  const all = view === "all";
  const back = all ? (
    <BackButton phone={phone} onBack={() => setView("returned")} />
  ) : null;
  const title = (
    <PanelTitle
      provider={provider}
      marked={!all}
      handle={phone && about ? about.handle : null}
    />
  );
  const peopleLast = Boolean(about) || settings !== undefined;
  const people = (
    <WhoCanMessage
      bot={bot}
      provider={provider}
      locked={locked}
      last={peopleLast}
    />
  );
  const body = all ? (
    <AllPlaces {...places} />
  ) : (
    <>
      {peopleLast ? null : people}
      <SetPlaces
        {...places}
        teams={teams}
        about={about ?? null}
        returned={view === "returned"}
        onAll={() => setView("all")}
      />
      {settings === undefined ? null : (
        <div className="min-w-0 border-t border-border/60">{settings}</div>
      )}
      {peopleLast ? people : null}
    </>
  );
  if (phone)
    return (
      <BotEditorOverlay leading={back} title={title} onClose={onClose}>
        <div
          className={cn(
            "-mx-4 flex min-h-0 min-w-0 flex-col overflow-y-auto px-4",
            // Jira's lines take back the padding a desktop panel gives.
            jira && "py-3",
          )}
        >
          {jira ? <JiraListening bot={bot} locked={locked} /> : body}
        </div>
      </BotEditorOverlay>
    );
  if (anchor === null) return null;
  return (
    <ChannelSubmenu
      anchor={anchor}
      name={name}
      title={
        <span className="flex min-w-0 items-center gap-1">
          {back}
          {title}
        </span>
      }
      footer={null}
      tall={jira ? "window" : true}
      onClose={onClose}
    >
      {jira ? (
        // Its lines reach the edges, so it takes the panel's own padding.
        <JiraListening bot={bot} locked={locked} />
      ) : (
        <div className="-my-2 flex min-w-0 flex-col">{body}</div>
      )}
    </ChannelSubmenu>
  );
}

function BackButton({
  phone,
  onBack,
}: {
  readonly phone: boolean;
  readonly onBack: () => void;
}): ReactNode {
  return (
    // A finger's target, without making the header taller or its title start
    // further in.
    <span className={cn("flex shrink-0", phone ? "-my-2.5 -ml-3" : "-ml-1.5")}>
      <Button
        ref={focusOnMount}
        type="button"
        variant="ghost"
        size={phone ? "icon-sm-touch" : "icon-xs"}
        aria-label="Back"
        onClick={onBack}
      >
        <ChevronLeft aria-hidden />
      </Button>
    </span>
  );
}

/** Both parts draw nothing for someone who may not read them. */
function WhoCanMessage(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  readonly locked: boolean;
  /** It comes after the places, set apart by a line. */
  readonly last: boolean;
}): ReactNode {
  const { bot, provider, locked } = props;
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col border-border/60 empty:hidden",
        props.last ? "border-t" : "border-b",
      )}
    >
      <BotServiceAudience bot={bot} provider={provider} locked={locked} />
      <BotKnownPeople bot={bot} provider={provider} locked={locked} />
    </div>
  );
}

function rowKey({ place, thread }: ConnectorPlaceRow): string {
  return JSON.stringify([place, thread]);
}

/** A thread that moved between two page loads is on both: the first stays. */
function withoutRepeats(
  rows: readonly ConnectorPlaceRow[],
): readonly ConnectorPlaceRow[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = rowKey(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function Places(
  props: PlacesProps & {
    readonly label: string;
    readonly rows: readonly ConnectorPlaceRow[];
    readonly levels: ConnectorPlacesResponse["levels"];
    readonly dense: boolean;
    readonly children: ReactNode;
  },
): ReactNode {
  const { bot, levels, dense } = props;
  return (
    <ul
      aria-label={props.label}
      className={cn(
        "flex min-w-0 flex-col",
        dense ? "py-1" : "divide-y divide-border/60",
      )}
    >
      {props.rows.map((row) => (
        <ListeningRow
          key={rowKey(row)}
          bot={bot}
          provider={props.provider}
          row={row}
          dense={dense}
        >
          <ListeningLevelSelect
            bot={bot}
            provider={props.provider}
            installKey={props.installKey}
            mentionsOnly={props.mentionsOnly}
            row={row}
            offered={row.thread === null ? levels.place : levels.thread}
            locked={props.locked}
          />
        </ListeningRow>
      ))}
      {props.children}
    </ul>
  );
}

function PlacesStatus(props: {
  readonly failed: boolean;
  readonly fetching: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  if (!props.failed)
    return (
      <AgentSpinningDots
        className="my-3 self-start"
        testId={undefined}
        variant={undefined}
        tone="muted"
      />
    );
  return (
    <div className="flex flex-wrap items-center gap-2 py-2.5">
      <span role="alert" className="text-ui-xs text-destructive">
        Couldn’t load what it hears.
      </span>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={props.fetching}
        onClick={props.onRetry}
      >
        Retry
        {props.fetching ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
      </Button>
    </div>
  );
}

function counted(count: number, one: string, many: string): string | null {
  if (count === 0) return null;
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

/** What a server without the list answers for: nobody could set a level. */
const NOTHING_SET: ConnectorPlacesResponse = {
  places: [],
  threads: [],
  counts: { places: 0, threads: 0 },
  levels: { place: [], thread: [] },
  nextCursor: null,
};

function SetPlaces(
  props: PlacesProps & {
    readonly teams: number | null;
    readonly about: ListeningBot | null;
    readonly returned: boolean;
    readonly onAll: () => void;
  },
): ReactNode {
  const { returned, onAll, teams, about, ...places } = props;
  const { bot, provider, installKey } = places;
  const read = useBotSetPlacesQuery(bot, provider, installKey, true);
  useRefetchOnWindowFocus(read.refetch);
  const page = read.data === null ? NOTHING_SET : read.data;
  if (page === undefined)
    return (
      <PlacesStatus
        failed={read.isError}
        fetching={read.isFetching}
        onRetry={() => void read.refetch()}
      />
    );
  const rows = [...page.places, ...page.threads];
  const { counts } = page;
  const locked = props.locked || page.canEdit === false;
  return (
    <>
      <Places
        {...places}
        locked={locked}
        label="What it hears"
        rows={rows}
        levels={page.levels}
        dense={false}
      >
        <Everywhere
          bot={bot}
          provider={provider}
          mentionsOnly={places.mentionsOnly}
          about={about}
          alone={rows.length === 0}
        />
      </Places>
      {listeningWords(provider).countsAll ? (
        <WhereItIs
          bot={bot}
          provider={provider}
          installKey={installKey}
          counts={counts}
          teams={teams}
          about={about}
          returned={returned}
          onAll={onAll}
        />
      ) : null}
    </>
  );
}

/** How many places and threads there are, which opens them all. */
function WhereItIs(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  readonly installKey: string | null;
  readonly counts: ConnectorPlacesResponse["counts"];
  readonly teams: number | null;
  readonly about: ListeningBot | null;
  readonly returned: boolean;
  readonly onAll: () => void;
}): ReactNode {
  const { bot, provider, counts, teams, about } = props;
  const everything = [
    (counts.places === 0 ? null : counted(teams ?? 0, "team", "teams")) ?? [],
    counted(counts.places, "channel", "channels") ?? [],
    counted(counts.threads, "thread", "threads") ?? [],
  ].flat();
  if (about !== null && everything.length === 0) return null;
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col border-t border-border/60 pt-1",
        about !== null && "pb-1",
      )}
    >
      {everything.length === 0 ? (
        <p className="py-1.5 text-ui-xs text-muted-foreground">
          In no channels yet
        </p>
      ) : (
        <Button
          ref={props.returned ? focusOnMount : undefined}
          type="button"
          variant="muted"
          size="xs"
          className="-mx-[calc(0.5rem+1px)] justify-between pointer-coarse:min-h-11"
          onClick={props.onAll}
        >
          {about === null || counts.places === 0 ? (
            everything.join(", ")
          ) : (
            <PlaceNames
              bot={bot}
              provider={provider}
              installKey={props.installKey}
              count={counts.places}
            />
          )}
          <ChevronRight aria-hidden />
        </Button>
      )}
    </div>
  );
}

/** What the bot hears where nobody set a level, and who hears it. */
function Everywhere(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  /** Discord keeps messages that mention no bot from Traycer. */
  readonly mentionsOnly: boolean;
  readonly about: ListeningBot | null;
  /** No place has a level of its own. */
  readonly alone: boolean;
}): ReactNode {
  const { bot, provider, about, alone } = props;
  const words = listeningWords(provider);
  const unset = props.mentionsOnly ? "Mentions, direct messages" : words.unset;
  if (about === null && !words.unsetNamesBot)
    return (
      <li className="py-2.5">
        <div className="text-ui-sm text-foreground">
          {alone ? "Everywhere" : "Everywhere else"}
        </div>
        <div className="mt-0.5 text-ui-xs text-muted-foreground">{unset}</div>
      </li>
    );
  return (
    <li className="py-2.5">
      <div className="text-ui-sm text-foreground">
        {alone ? unset : "Everywhere else"}
      </div>
      {about === null ? (
        <ListeningReceiver
          bot={bot}
          provider={provider}
          receiverChatId={null}
          beside={alone ? null : unset}
          cutsBeside={false}
          thread={false}
        />
      ) : (
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
          <TaskChatMark
            chat={{ chatId: bot.botChatId, ownerUserId: null, hostId: null }}
            className="size-3.5"
            fallback={null}
            mascotSize={14}
          />
          <span className="min-w-0 wrap-anywhere">
            {alone ? about.name : `${about.name} · ${unset}`}
          </span>
        </div>
      )}
    </li>
  );
}

/** "In Launch team, Support and 1 more"; a count until the names are read. */
function PlaceNames(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  readonly installKey: string | null;
  readonly count: number;
}): ReactNode {
  const read = useBotAllPlacesQuery(
    props.bot,
    props.provider,
    props.installKey,
  );
  const names = (read.data?.pages[0].places ?? []).map((row) =>
    fullRowName(row, props.provider),
  );
  return (
    <span className="min-w-0 truncate">
      {names.length === 0
        ? counted(props.count, "group", "groups")
        : `In ${firstNames(names, props.count)}`}
    </span>
  );
}

function firstNames(names: readonly string[], count: number): string {
  const first = names.slice(0, 2);
  const more = count - first.length;
  if (more <= 0) return first.join(" and ");
  return `${first.join(", ")} and ${more.toLocaleString()} more`;
}

interface PlacesSection {
  readonly key: string;
  readonly label: string;
  readonly rows: readonly ConnectorPlaceRow[];
}

/**
 * Places under the name the service lists them under, as a team's channels,
 * by that name. Those it lists under nothing are under `label`.
 */
function placeSections(
  places: readonly ConnectorPlaceRow[],
  label: string,
): readonly PlacesSection[] {
  const groups = new Set(places.map(placeGroup));
  return [
    ...[...groups]
      .filter((group) => group !== null)
      .toSorted((a, b) => a.localeCompare(b))
      .map((group) => ({ key: `group:${group}`, label: group, group })),
    { key: "places", label, group: null },
  ].map(({ key, label, group }) => ({
    key,
    label,
    rows: places.filter((row) => placeGroup(row) === group),
  }));
}

function AllPlaces(props: PlacesProps): ReactNode {
  const { bot, provider, installKey } = props;
  const words = listeningWords(provider);
  const [search, setSearch] = useState("");
  const read = useBotAllPlacesQuery(bot, provider, installKey);
  useRefetchOnWindowFocus(read.refetch);
  if (read.data === undefined)
    return (
      <PlacesStatus
        failed={read.isError}
        fetching={read.isFetching}
        onRetry={() => void read.refetch()}
      />
    );
  const { pages } = read.data;
  const locked = props.locked || pages[0].canEdit === false;
  const text = search.trim().toLowerCase();
  const found = (row: ConnectorPlaceRow): boolean =>
    [
      fullRowName(row, provider),
      threadPlace(row),
      namedThread(row, provider),
    ].some((name) => name?.toLowerCase().includes(text) === true);
  const sections = [
    ...placeSections(
      withoutRepeats(pages.flatMap((page) => page.places)).filter(found),
      words.places,
    ),
    {
      key: "threads",
      label: "Threads",
      rows: withoutRepeats(pages.flatMap((page) => page.threads)).filter(found),
    },
  ].filter((section) => section.rows.length > 0);
  return (
    <>
      <div className="relative mt-2 min-w-0">
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="text"
          size="sm"
          value={search}
          placeholder={words.search.placeholder}
          aria-label={words.search.label}
          autoComplete="off"
          spellCheck={false}
          className="pl-8"
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      {sections.map(({ key, label, rows }, index) => (
        <div
          key={key}
          className={cn(
            "flex min-w-0 flex-col pt-2.5",
            index > 0 && "border-t border-border/60",
          )}
        >
          <h3 className="truncate text-ui-xs font-semibold text-muted-foreground">
            {label}
          </h3>
          <Places
            {...props}
            locked={locked}
            label={label}
            rows={rows}
            levels={pages[0].levels}
            dense
          >
            {null}
          </Places>
        </div>
      ))}
      {sections.length === 0 && !read.hasNextPage ? (
        <p role="status" className="py-2.5 text-ui-xs text-muted-foreground">
          No matches
        </p>
      ) : null}
      {read.hasNextPage ? (
        <Button
          type="button"
          variant="muted"
          size="xs"
          className="-mx-[calc(0.5rem+1px)] justify-start pointer-coarse:min-h-11"
          disabled={read.isFetchingNextPage}
          onClick={() => void read.fetchNextPage()}
        >
          Show older
          {read.isFetchingNextPage ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
        </Button>
      ) : null}
      {read.isFetchNextPageError && !read.isFetchingNextPage ? (
        <p role="alert" className="pb-2 text-ui-xs text-destructive">
          Couldn’t load older threads.
        </p>
      ) : null}
    </>
  );
}

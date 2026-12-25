import { useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ConnectorPlaceRow,
  ConnectorPlacesResponse,
} from "@traycer/protocol/environment/connector-places";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import { ChannelSubmenu } from "@/components/task-bots/bot-channels/channel-submenu";
import { ListeningLevelSelect } from "@/components/task-bots/bot-channels/listening/listening-level-select";
import {
  namedThread,
  rowName,
  threadPlace,
} from "@/components/task-bots/bot-channels/listening/listening-names";
import { ListeningRow } from "@/components/task-bots/bot-channels/listening/listening-row";
import { listeningWords } from "@/components/task-bots/bot-channels/listening/listening-words";
import { BOT_CONNECTION_COPY } from "@/components/task-bots/bot-connections-copy";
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

export interface BotListeningPanelProps {
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  /** The row it hangs from; a phone's sheet needs none. */
  readonly anchor: HTMLElement | null;
  readonly locked: boolean;
  /** The bot by its name and its account there, for a service that shows them. */
  readonly about?: ListeningBot;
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
  const { bot, provider, anchor, locked, about, onClose } = props;
  const phone = useBotEditorSheet();
  const [view, setView] = useState<"opened" | "all" | "returned">("opened");
  const name = listeningWords(provider).title;
  const all = view === "all";
  const back = all ? (
    // A finger's target, without making the header taller or its title start
    // further in.
    <span className={cn("flex shrink-0", phone ? "-my-2.5 -ml-3" : "-ml-1.5")}>
      <Button
        ref={focusOnMount}
        type="button"
        variant="ghost"
        size={phone ? "icon-sm-touch" : "icon-xs"}
        aria-label="Back"
        onClick={() => setView("returned")}
      >
        <ChevronLeft aria-hidden />
      </Button>
    </span>
  ) : null;
  const title = (
    <PanelTitle
      provider={provider}
      marked={!all}
      handle={phone && about ? about.handle : null}
    />
  );
  const body = all ? (
    <AllPlaces bot={bot} provider={provider} locked={locked} />
  ) : (
    <>
      {about ? null : (
        <WhoCanMessage bot={bot} provider={provider} last={false} />
      )}
      <SetPlaces
        bot={bot}
        provider={provider}
        locked={locked}
        about={about ?? null}
        returned={view === "returned"}
        onAll={() => setView("all")}
      />
      {about ? <WhoCanMessage bot={bot} provider={provider} last /> : null}
    </>
  );
  if (phone)
    return (
      <BotEditorOverlay leading={back} title={title} onClose={onClose}>
        <div className="-mx-4 flex min-h-0 min-w-0 flex-col overflow-y-auto px-4">
          {body}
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
      tall
      onClose={onClose}
    >
      <div className="-my-2 flex min-w-0 flex-col">{body}</div>
    </ChannelSubmenu>
  );
}

/**
 * Both parts draw nothing for someone who may not read them, and the title
 * goes with them.
 */
function WhoCanMessage(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  /** It comes after the places, set apart by a line. */
  readonly last: boolean;
}): ReactNode {
  const { bot, provider } = props;
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-2 py-2.5 has-[>:last-child:empty]:hidden",
        props.last && "border-t border-border/60",
      )}
    >
      <h3 className="text-ui-sm text-foreground">
        {BOT_CONNECTION_COPY.audience}
      </h3>
      <div className="flex min-w-0 flex-col rounded-lg border border-border/60">
        <BotServiceAudience bot={bot} provider={provider} />
        <BotKnownPeople bot={bot} provider={provider} />
      </div>
    </div>
  );
}

interface PlacesProps {
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  readonly locked: boolean;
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
  const { bot, provider, locked, levels, dense } = props;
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
          provider={provider}
          row={row}
          dense={dense}
        >
          <ListeningLevelSelect
            bot={bot}
            provider={provider}
            row={row}
            offered={row.thread === null ? levels.place : levels.thread}
            locked={locked}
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

function SetPlaces(
  props: PlacesProps & {
    readonly about: ListeningBot | null;
    readonly returned: boolean;
    readonly onAll: () => void;
  },
): ReactNode {
  const { bot, provider, about } = props;
  const read = useBotSetPlacesQuery(bot, provider, true);
  useRefetchOnWindowFocus(read.refetch);
  const page = read.data;
  if (!page)
    return (
      <PlacesStatus
        failed={read.isError}
        fetching={read.isFetching}
        onRetry={() => void read.refetch()}
      />
    );
  const rows = [...page.places, ...page.threads];
  const locked = props.locked || page.canEdit === false;
  return (
    <>
      <Places
        bot={bot}
        provider={provider}
        locked={locked}
        label="What it hears"
        rows={rows}
        levels={page.levels}
        dense={false}
      >
        <Everywhere
          bot={bot}
          provider={provider}
          about={about}
          alone={rows.length === 0}
        />
      </Places>
      <WhereItIs
        bot={bot}
        provider={provider}
        counts={page.counts}
        about={about}
        returned={props.returned}
        onAll={props.onAll}
      />
    </>
  );
}

/** How many places and threads there are, which opens them all. */
function WhereItIs(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  readonly counts: ConnectorPlacesResponse["counts"];
  readonly about: ListeningBot | null;
  readonly returned: boolean;
  readonly onAll: () => void;
}): ReactNode {
  const { bot, provider, counts, about } = props;
  const everything = [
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
            <PlaceNames bot={bot} provider={provider} count={counts.places} />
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
  readonly about: ListeningBot | null;
  /** No place has a level of its own. */
  readonly alone: boolean;
}): ReactNode {
  const { bot, about, alone } = props;
  const { unset } = listeningWords(props.provider);
  if (about === null)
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
    </li>
  );
}

/** "In Launch team, Support and 1 more"; a count until the names are read. */
function PlaceNames(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  readonly count: number;
}): ReactNode {
  const read = useBotAllPlacesQuery(props.bot, props.provider);
  const names = (read.data?.pages[0].places ?? []).map(rowName);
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

function AllPlaces(props: PlacesProps): ReactNode {
  const { bot, provider } = props;
  const words = listeningWords(provider);
  const [search, setSearch] = useState("");
  const read = useBotAllPlacesQuery(bot, provider);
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
    [rowName(row), threadPlace(row), namedThread(row, provider)].some(
      (name) => name?.toLowerCase().includes(text) === true,
    );
  const groups = [
    {
      label: words.places,
      rows: withoutRepeats(pages.flatMap((page) => page.places)).filter(found),
    },
    {
      label: "Threads",
      rows: withoutRepeats(pages.flatMap((page) => page.threads)).filter(found),
    },
  ].filter((group) => group.rows.length > 0);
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
      {groups.map(({ label, rows }, index) => (
        <div
          key={label}
          className={cn(
            "flex min-w-0 flex-col pt-2.5",
            index > 0 && "border-t border-border/60",
          )}
        >
          <h3 className="text-ui-xs font-semibold text-muted-foreground">
            {label}
          </h3>
          <Places
            bot={bot}
            provider={provider}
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
      {groups.length === 0 && !read.hasNextPage ? (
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

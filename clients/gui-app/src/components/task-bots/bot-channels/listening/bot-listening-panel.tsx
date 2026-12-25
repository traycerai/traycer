import { useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ConnectorPlaceRow,
  ConnectorPlacesResponse,
} from "@traycer/protocol/environment/connector-places";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import { ChannelSubmenu } from "@/components/task-bots/bot-channels/channel-submenu";
import { ListeningLevelSelect } from "@/components/task-bots/bot-channels/listening/listening-level-select";
import {
  fullRowName,
  placeGroup,
  threadPlace,
} from "@/components/task-bots/bot-channels/listening/listening-names";
import {
  ListeningReceiver,
  ListeningRow,
} from "@/components/task-bots/bot-channels/listening/listening-row";
import {
  listeningWords,
  type ListeningWords,
} from "@/components/task-bots/bot-channels/listening/listening-words";
import { BotEditorOverlay } from "@/components/task-bots/bot-editor-overlay";
import { BotKnownPeople } from "@/components/task-bots/bot-people/bot-known-people";
import { BotServiceAudience } from "@/components/task-bots/bot-people/bot-service-audience";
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
  /**
   * The service's own settings, between what the bot hears and who can message
   * it. A service without any leads with the people.
   */
  readonly settings?: ReactNode;
  readonly onClose: () => void;
}

/** The control that led here left with its view, so focus moves on. */
function focusOnMount(node: HTMLElement | null): void {
  node?.focus();
}

/**
 * Who can message the bot in one service and what it hears there: the places
 * somebody set, then every place and thread behind the count under them.
 */
export function BotListeningPanel(props: BotListeningPanelProps): ReactNode {
  const { teams, anchor, settings, onClose, ...places } = props;
  const { bot, provider } = places;
  const words = listeningWords(provider);
  const phone = useBotEditorSheet();
  const [view, setView] = useState<"opened" | "all" | "returned">("opened");
  const name =
    words.title ?? `Listening in ${connectorProviderLabel(provider)}`;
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
    <span className="flex min-w-0 items-center gap-2 text-ui-sm font-medium text-foreground">
      {all ? null : (
        <span aria-hidden className="contents">
          <ConnectorMarkImage
            id={provider}
            className="size-3.5"
            fallback={null}
          />
        </span>
      )}
      <span className="truncate">{name}</span>
    </span>
  );
  const people = (
    <WhoCanMessage
      bot={bot}
      provider={provider}
      last={settings !== undefined}
    />
  );
  const body = all ? (
    <AllPlaces {...places} />
  ) : (
    <>
      {settings === undefined ? people : null}
      <SetPlaces
        {...places}
        teams={teams}
        returned={view === "returned"}
        onAll={() => setView("all")}
      />
      {settings === undefined ? null : (
        <>
          <div className="min-w-0 border-t border-border/60">{settings}</div>
          {people}
        </>
      )}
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

/** Both parts draw nothing for someone who may not read them. */
function WhoCanMessage(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  /** Under the other settings, not over them. */
  readonly last: boolean;
}): ReactNode {
  const { bot, provider, last } = props;
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col border-border/60 empty:hidden",
        last ? "border-t" : "border-b",
      )}
    >
      <BotServiceAudience bot={bot} provider={provider} />
      <BotKnownPeople bot={bot} provider={provider} />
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
  const words = listeningWords(props.provider);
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
          row={row}
          words={words}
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

/** What the bot hears in every place that no row over this one names. */
function Elsewhere(props: {
  readonly bot: ConnectorBotKey;
  readonly words: ListeningWords;
  readonly heard: string;
  /** No place is listed over it. */
  readonly alone: boolean;
}): ReactNode {
  const { bot, words, heard, alone } = props;
  if (!words.elsewhereNamesBot)
    return (
      <li className="py-2.5">
        <div className="text-ui-sm text-foreground">
          {alone ? "Everywhere" : "Everywhere else"}
        </div>
        <div className="mt-0.5 text-ui-xs text-muted-foreground">{heard}</div>
      </li>
    );
  return (
    <li className="py-2.5">
      <div className="text-ui-sm text-foreground">
        {alone ? heard : "Everywhere else"}
      </div>
      <ListeningReceiver
        bot={bot}
        receiverChatId={null}
        words={words}
        beside={alone ? null : heard}
        thread={false}
      />
    </li>
  );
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
    readonly returned: boolean;
    readonly onAll: () => void;
  },
): ReactNode {
  const { returned, onAll, teams, ...places } = props;
  const { bot, provider, installKey } = places;
  const read = useBotSetPlacesQuery(bot, provider, installKey, true);
  useRefetchOnWindowFocus(read.refetch);
  const words = listeningWords(provider);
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
  const everything = [
    (counts.places === 0 ? null : counted(teams ?? 0, "team", "teams")) ?? [],
    counted(counts.places, "channel", "channels") ?? [],
    counted(counts.threads, "thread", "threads") ?? [],
  ].flat();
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
        <Elsewhere
          bot={bot}
          words={words}
          heard={
            props.mentionsOnly ? "Mentions, direct messages" : words.elsewhere
          }
          alone={rows.length === 0}
        />
      </Places>
      {words.countsAll ? (
        <div className="flex min-w-0 flex-col border-t border-border/60 pt-1">
          {everything.length === 0 ? (
            <p className="py-1.5 text-ui-xs text-muted-foreground">
              In no channels yet
            </p>
          ) : (
            <Button
              ref={returned ? focusOnMount : undefined}
              type="button"
              variant="muted"
              size="xs"
              className="-mx-[calc(0.5rem+1px)] justify-between pointer-coarse:min-h-11"
              onClick={onAll}
            >
              {everything.join(", ")}
              <ChevronRight aria-hidden />
            </Button>
          )}
        </div>
      ) : null}
    </>
  );
}

interface PlacesSection {
  readonly key: string;
  readonly label: string;
  readonly rows: readonly ConnectorPlaceRow[];
}

/**
 * Places under the name the service lists them under, as a team's channels,
 * by that name. Those it lists under nothing are the channels.
 */
function placeSections(
  places: readonly ConnectorPlaceRow[],
): readonly PlacesSection[] {
  const groups = new Set(places.map(placeGroup));
  return [
    ...[...groups]
      .filter((group) => group !== null)
      .toSorted((a, b) => a.localeCompare(b))
      .map((group) => ({ key: `group:${group}`, label: group, group })),
    { key: "places", label: "Channels", group: null },
  ].map(({ key, label, group }) => ({
    key,
    label,
    rows: places.filter((row) => placeGroup(row) === group),
  }));
}

function AllPlaces(props: PlacesProps): ReactNode {
  const { bot, provider, installKey } = props;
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
  const words = listeningWords(provider);
  const locked = props.locked || pages[0].canEdit === false;
  const text = search.trim().toLowerCase();
  const found = (row: ConnectorPlaceRow): boolean =>
    fullRowName(row, words).toLowerCase().includes(text) ||
    threadPlace(row)?.toLowerCase().includes(text) === true;
  const sections = [
    ...placeSections(
      withoutRepeats(pages.flatMap((page) => page.places)).filter(found),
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
          placeholder="Search"
          aria-label="Search channels and threads"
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

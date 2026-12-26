import { use, useState, type ReactElement, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type { ConnectorReceivedEvent } from "@traycer/protocol/environment/connector-bot-settings";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { eventKindWord } from "@/components/chat/segments/trigger-row-words";
import { LeaveBotSettingsContext } from "@/components/task-bots/bot-settings-leave";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  useConnectorReceived,
  type ConnectorReceivedFrom,
} from "@/hooks/bot-connectors/use-connector-received-query";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { formatTimeOrDay, useSampledNow } from "@/lib/relative-time";
import { useUsageBotLinks } from "./use-usage-bot-links";

/**
 * What a connection sent a bot, on the button that opens it: beside it, or as
 * a sheet on a phone. A row opens the chat at what the bot did with it.
 */
export function ReceivedList(props: {
  readonly bot: ConnectorUsageBot;
  readonly from: ConnectorReceivedFrom;
  /** The button that opens it. */
  readonly children: ReactElement;
}): ReactNode {
  const { bot, from } = props;
  const phone = useIsMobileViewport();
  const [open, setOpen] = useState(false);
  const rows = (
    <ReceivedRows
      key={usageBotKey(bot)}
      bot={bot}
      from={from}
      onOpened={() => setOpen(false)}
    />
  );
  if (!phone)
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>{props.children}</PopoverTrigger>
        <PopoverContent
          align="end"
          layout="bare"
          aria-label={`What ${bot.title} received`}
          className="max-h-(--radix-popover-content-available-height) w-97.5 max-w-(--radix-popover-content-available-width) overflow-y-auto"
        >
          {rows}
        </PopoverContent>
      </Popover>
    );
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>{props.children}</SheetTrigger>
      <SheetContent
        side="bottom"
        className="gap-0 pb-safe-bottom"
        aria-describedby={undefined}
      >
        <SheetHeader>
          <SheetTitle>{bot.title}</SheetTitle>
        </SheetHeader>
        <div className="min-h-0 overflow-y-auto pb-4">{rows}</div>
      </SheetContent>
    </Sheet>
  );
}

function ReceivedRows(props: {
  readonly bot: ConnectorUsageBot;
  readonly from: ConnectorReceivedFrom;
  readonly onOpened: () => void;
}): ReactNode {
  const { taskId, botOwnerKey, botChatId } = props.bot;
  const { openDelivery } = useUsageBotLinks();
  const leave = use(LeaveBotSettingsContext);
  const now = useSampledNow();
  const read = useConnectorReceived(
    { taskId, botOwnerKey, botChatId },
    props.from,
  );
  const { data: events = [], isFetching, isError, hasNextPage } = read;
  // An answer in place stays when a later page fails.
  const older = events.length > 0;
  const showMore = (): void => {
    void (hasNextPage ? read.fetchNextPage() : read.refetch());
  };
  return (
    <div className="flex min-w-0 flex-col divide-y text-ui-sm">
      {older ? (
        <ul className="min-w-0 divide-y">
          {events.map((event) => (
            <ReceivedRow
              key={event.deliveryId}
              event={event}
              time={formatTimeOrDay(Date.parse(event.at), now)}
              onOpen={(chatId) => {
                props.onOpened();
                // The row that was pressed has gone with its list.
                leave(
                  () => openDelivery(taskId, chatId, event.deliveryId),
                  null,
                );
              }}
            />
          ))}
        </ul>
      ) : null}
      <ReceivedEnd
        state={endOf({ isFetching, isError, older, hasNextPage })}
        onPress={showMore}
      />
    </div>
  );
}

type ListEnd = "loading" | "failed" | "none" | "more" | null;

function endOf(read: {
  readonly isFetching: boolean;
  readonly isError: boolean;
  readonly older: boolean;
  readonly hasNextPage: boolean;
}): ListEnd {
  if (read.isFetching) return "loading";
  if (read.isError) return "failed";
  if (read.hasNextPage) return "more";
  return read.older ? null : "none";
}

/** What stands under the rows, or in their place. */
function ReceivedEnd(props: {
  readonly state: ListEnd;
  readonly onPress: () => void;
}): ReactNode {
  const { state } = props;
  if (state === null) return null;
  return (
    <div className="flex min-h-9 items-center justify-center gap-2 px-3 text-muted-foreground">
      {state === "loading" ? (
        <AgentSpinningDots
          className={undefined}
          testId="received-loading"
          variant={undefined}
          tone="muted"
        />
      ) : null}
      {state === "failed" ? (
        <span role="status" className="text-destructive">
          Couldn't load incidents.
        </span>
      ) : null}
      {state === "none" ? "No incidents" : null}
      {state === "more" || state === "failed" ? (
        <Button type="button" variant="muted" size="sm" onClick={props.onPress}>
          {state === "more" ? "Show older" : "Retry"}
        </Button>
      ) : null}
    </div>
  );
}

function ReceivedRow(props: {
  readonly event: ConnectorReceivedEvent;
  readonly time: string;
  readonly onOpen: (chatId: string) => void;
}): ReactNode {
  const { title, kind, missed, level, place, chatId } = props.event;
  const about = [
    missed === undefined ? null : missedWords(missed),
    kind === undefined ? null : eventKindWord(kind),
    level === null ? null : capitalized(level),
    place,
  ].filter((part) => part !== null);
  const content = (
    <>
      <span className="w-18 shrink-0 text-muted-foreground tabular-nums">
        {props.time}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="wrap-anywhere">{title}</span>
        {about.length === 0 ? null : (
          <span className="text-ui-xs wrap-anywhere text-muted-foreground">
            {about.join(" · ")}
          </span>
        )}
      </span>
    </>
  );
  const row = "flex min-h-11 w-full min-w-0 items-center gap-3 px-3 py-2";
  return (
    <li>
      {chatId === undefined ? (
        // This person can't open the chat it went to.
        <div className={row}>{content}</div>
      ) : (
        <button
          type="button"
          className={`${row} text-left outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:bg-foreground/8`}
          onClick={() => props.onOpen(chatId)}
        >
          {content}
          <ChevronRight
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
          />
        </button>
      )}
    </li>
  );
}

/**
 * "Missed · 1 was still open": how it stood when the bot was told, which is all
 * the server keeps. One event alone says what it is in place of the count.
 */
function missedWords({
  count,
  open,
}: NonNullable<ConnectorReceivedEvent["missed"]>): string {
  if (count === 1) return "Missed";
  if (open === 0) return "Missed · all resolved";
  return `Missed · ${String(open)} ${open === 1 ? "was" : "were"} still open`;
}

function capitalized(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

import { useRef, useState, type ReactNode } from "react";
import { ChevronRight, Ellipsis } from "lucide-react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { useThreadDisplayTitle } from "@/components/task-bots/task-panel/use-thread-display-title";
import {
  readThreadPath,
  type ThreadHeaderTile,
  type ThreadPathRow,
} from "@/components/courier/thread-path";
import { openBotChat } from "@/components/courier/thread-tile-chat";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { useIsTextTruncated } from "@/hooks/ui/use-is-text-truncated";
import {
  CHAT_POWERS_ROW_LINE,
  type ChatPowers,
} from "@/lib/bots-in-tasks/chat-powers";
import { openThread } from "@/lib/bots-in-tasks/open-task-pane";
import { taskRowChatOpens } from "@/components/task-bots/task-panel/task-panel-open";
import {
  readChatPowers,
  useChatRowPowers,
} from "@/lib/bots-in-tasks/use-chat-powers";
import { displayTitle } from "@/lib/display-title";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { cn } from "@/lib/utils";

/** The tile's thread, and the owner its session names now, as a press reads it. */
interface PathPress {
  readonly tile: ThreadHeaderTile;
  readonly readSessionOwnerUserId: () => string | null;
}

/**
 * The line over a thread started from another thread: its bot, "•••" for the
 * threads between the bot and the one it came from, that thread, then this
 * one. The bot opens as the header's bot button opens it, and a thread as its
 * Bots list row opens it. An archived or set-aside thread is named and opens
 * nothing. `current` is this thread's mark and title; `trailing` is what the
 * line holds after them, its deleted-message note.
 *
 * The labels take the room left by the marks, chevrons and "•••": the bot's
 * name takes at most two fifths of the path; while this thread is named, the
 * source's title takes at most two fifths too, the two shrink together when
 * the row runs short, and this thread's title keeps at least `min-w-16` and
 * takes the rest. Without it, the source's title takes the rest. On a line
 * under 34rem that folds threads, the bot is its face alone.
 */
export function CourierThreadPathRow(props: {
  readonly press: PathPress;
  readonly row: ThreadPathRow;
  readonly title: string;
  readonly mark: ReactNode;
  readonly trailing: ReactNode;
}): ReactNode {
  const { press, row } = props;
  return (
    <div
      data-testid="courier-thread-header"
      data-mobile-shell-touch-scope=""
      className="@container/thread-header flex min-w-0 shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-4 py-2 text-ui-sm"
    >
      <nav
        aria-label="Thread path"
        // Forced colours drop a button's focus ring, a shadow, and draw this
        // transparent outline in the system colour instead.
        className="flex min-w-0 flex-1 items-center gap-1.5 [&_button:focus-visible]:outline-hidden"
      >
        <PathBot
          press={press}
          bot={row.bot}
          faceOnly={row.botFaceOnly}
          yields={row.folded.length > 0}
        />
        <PathChevron />
        {row.folded.length > 0 ? (
          <>
            <PathFoldMenu press={press} bot={row.bot} folded={row.folded} />
            <PathChevron />
          </>
        ) : null}
        <PathSource
          press={press}
          thread={row.source}
          capped={row.showsCurrent}
        />
        {row.showsCurrent ? (
          <>
            <PathChevron />
            {props.mark}
            <PathCurrent title={props.title} />
          </>
        ) : (
          <span className="sr-only" aria-current="page">
            {props.title}
          </span>
        )}
      </nav>
      {props.trailing}
    </div>
  );
}

function PathChevron(): ReactNode {
  return (
    <ChevronRight
      className="size-3.5 shrink-0 text-muted-foreground"
      aria-hidden
    />
  );
}

/**
 * The bot, which opens its chat as the header's bot button does: its face and
 * name, or its face alone beside "•••" on a phone.
 */
function PathBot(props: {
  readonly press: PathPress;
  readonly bot: TaskChatRow;
  readonly faceOnly: boolean;
  /** Beside "•••" its name gives way to the threads' on a narrow line. */
  readonly yields: boolean;
}): ReactNode {
  const { press, bot, faceOnly, yields } = props;
  const name = displayTitle(bot.title, "bot");
  const { ref, isTruncated } = useIsTextTruncated<HTMLSpanElement>(name);
  return (
    <TooltipWrapper
      label={faceOnly || yields || isTruncated ? name : null}
      side="bottom"
      sideOffset={undefined}
      align="start"
    >
      <Button
        type="button"
        variant="ghost"
        // Its face alone is an icon a finger needs a full target for.
        size={faceOnly ? "icon-sm-touch" : "sm"}
        aria-label={`Open ${name}`}
        className="min-w-0 max-w-2/5 shrink"
        onClick={() => {
          openPathBot(press, bot);
        }}
      >
        <BotMascot chatId={bot.id} appearance={bot.appearance ?? null} />
        {faceOnly ? null : (
          <span
            ref={ref}
            className={cn(
              "truncate",
              yields && "@max-[34rem]/thread-header:hidden",
            )}
          >
            {name}
          </span>
        )}
      </Button>
    </TooltipWrapper>
  );
}

/**
 * The thread this one was started from: a button that opens it, or its name
 * alone, dimmed, when it is archived or set aside. `capped` while this thread
 * is named after it; otherwise it takes the rest of the line.
 */
function PathSource(props: {
  readonly press: PathPress;
  readonly thread: TaskChatRow;
  readonly capped: boolean;
}): ReactNode {
  const { press, thread } = props;
  const title = useThreadDisplayTitle(thread);
  const powers = useChatRowPowers(thread.id, thread.hostId);
  const why = closedWhy(thread, powers);
  const { ref, isTruncated } = useIsTextTruncated<HTMLSpanElement>(title);
  const width = props.capped ? "max-w-2/5 shrink" : "flex-1";
  const label = isTruncated ? title : null;
  if (why !== null) {
    return (
      <TooltipWrapper
        label={label === null ? why : `${label}: ${why}`}
        side="bottom"
        sideOffset={undefined}
        align="start"
      >
        <span
          ref={ref}
          className={cn(
            "min-w-0 truncate px-2.5 text-muted-foreground opacity-50",
            width,
          )}
        >
          {title}
          <span className="sr-only">, {why}</span>
        </span>
      </TooltipWrapper>
    );
  }
  return (
    <TooltipWrapper
      label={label}
      side="bottom"
      sideOffset={undefined}
      align="start"
    >
      <Button
        type="button"
        variant="muted"
        size="sm"
        aria-label={`Open ${title}`}
        className={cn("min-w-0 justify-start", width)}
        onClick={() => {
          openPathThread(press, thread);
        }}
      >
        <span ref={ref} className="truncate">
          {title}
        </span>
      </Button>
    </TooltipWrapper>
  );
}

/** This thread, named as the header names it; it opens nothing. */
function PathCurrent(props: { readonly title: string }): ReactNode {
  const { ref, isTruncated } = useIsTextTruncated<HTMLElement>(props.title);
  return (
    <TooltipWrapper
      label={isTruncated ? props.title : null}
      side="bottom"
      sideOffset={undefined}
      align="start"
    >
      <b
        ref={ref}
        aria-current="page"
        className="min-w-16 flex-1 truncate font-semibold text-foreground"
      >
        {props.title}
      </b>
    </TooltipWrapper>
  );
}

/**
 * "•••", whose menu lists the bot, which the line may draw as its face alone,
 * then the threads between it and the source, oldest first, each by its full
 * title. An archived or set-aside one is listed and
 * cannot be chosen. After a thread opens, its tab keeps the focus.
 *
 * The menu is its tile's: when the tile stops showing, as when another tab
 * comes to the front, the menu is mounted afresh and closed, so it never
 * floats over the next chat or opens anything from it, and the focus goes to
 * no hidden trigger. It reads in the direction its line does.
 */
function PathFoldMenu(props: {
  readonly press: PathPress;
  readonly bot: TaskChatRow;
  readonly folded: ReadonlyArray<TaskChatRow>;
}): ReactNode {
  const { press, bot, folded } = props;
  const opened = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [dir, setDir] = useState<"ltr" | "rtl">("ltr");
  const shown = useTileBodyVisible();
  const count = folded.length;
  return (
    <DropdownMenu
      key={shown ? "shown" : "hidden"}
      dir={dir}
      onOpenChange={(open) => {
        if (open) setDir(directionAt(trigger.current));
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="muted"
          size="icon-sm-touch"
          aria-label={
            count === 1 ? "Show 1 more thread" : `Show ${count} more threads`
          }
        >
          <Ellipsis aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-max max-w-[min(var(--container-sm),calc(var(--spacing-safe-dvw)-1rem))]"
        onCloseAutoFocus={(event) => {
          if (opened.current) event.preventDefault();
          opened.current = false;
        }}
      >
        <DropdownMenuItem
          className="items-start"
          onSelect={() => {
            opened.current = openPathBot(press, bot);
          }}
        >
          <span className="flex h-5 shrink-0 items-center">
            <BotMascot chatId={bot.id} appearance={bot.appearance ?? null} />
          </span>
          <span className="min-w-0 whitespace-normal wrap-anywhere">
            {displayTitle(bot.title, "bot")}
          </span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {folded.map((thread) => (
          <PathFoldItem
            key={thread.id}
            press={press}
            thread={thread}
            onOpened={() => {
              opened.current = true;
            }}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PathFoldItem(props: {
  readonly press: PathPress;
  readonly thread: TaskChatRow;
  readonly onOpened: () => void;
}): ReactNode {
  const { press, thread } = props;
  const title = useThreadDisplayTitle(thread);
  const powers = useChatRowPowers(thread.id, thread.hostId);
  const why = closedWhy(thread, powers);
  return (
    <DropdownMenuItem
      disabledReason={why}
      className="items-start"
      onSelect={() => {
        if (openPathThread(press, thread)) props.onOpened();
      }}
    >
      <span className="flex h-5 shrink-0 items-center">
        <ThreadMark className="size-3.5" />
      </span>
      <span className="min-w-0 whitespace-normal wrap-anywhere">{title}</span>
    </DropdownMenuItem>
  );
}

/** The writing direction `element` sits in, as the nearest `dir` above it says. */
function directionAt(element: HTMLElement | null): "ltr" | "rtl" {
  return element?.closest("[dir]")?.getAttribute("dir") === "rtl"
    ? "rtl"
    : "ltr";
}

/**
 * Why a thread of the path opens nothing: archived, still
 * being converted by its host, or set aside; `null` for a thread that opens
 * as its Bots list row does ({@link taskRowChatOpens}).
 */
function closedWhy(thread: TaskChatRow, powers: ChatPowers): string | null {
  if (taskRowChatOpens(thread, powers)) return null;
  if (thread.archivedAt !== null) return "Archived";
  if (thread.pendingMove) return CHAT_POWERS_ROW_LINE.unknown;
  return CHAT_POWERS_ROW_LINE["set-aside"];
}

/**
 * Opens the path's bot as the header's bot button does ({@link openBotChat}),
 * only while the path the task holds now, with the owner the tile's session
 * names now, still starts at that bot, on the host and with the owner it was
 * drawn with. Whether it opened.
 */
function openPathBot(press: PathPress, bot: TaskChatRow): boolean {
  const { tile } = press;
  const handle = getOpenEpicRegistry().peek(tile.taskId);
  if (handle === null) return false;
  const held = readThreadPath(
    handle.store.getState(),
    tile,
    press.readSessionOwnerUserId(),
  )?.bot;
  if (
    held === undefined ||
    held.id !== bot.id ||
    held.hostId !== bot.hostId ||
    held.userId !== bot.userId
  ) {
    return false;
  }
  openBotChat({
    taskId: tile.taskId,
    threadChatId: tile.chatId,
    botChatId: bot.id,
    sessionHostId: tile.sessionHostId,
    owner: tile.owner,
    instanceId: tile.instanceId,
  });
  return true;
}

/**
 * Opens the path's thread `thread` as its Bots list row does
 * ({@link openThread}), only while the path the task holds now, with the
 * owner the tile's session names now, still names that chat on the host and
 * with the owner it was drawn with, and it opens as its Bots list row would
 * ({@link taskRowChatOpens}). Whether it opened.
 */
function openPathThread(press: PathPress, thread: TaskChatRow): boolean {
  const { tile } = press;
  const handle = getOpenEpicRegistry().peek(tile.taskId);
  if (handle === null) return false;
  const row = readThreadPath(
    handle.store.getState(),
    tile,
    press.readSessionOwnerUserId(),
  )?.threads.find(
    (held) =>
      held.id === thread.id &&
      held.hostId === thread.hostId &&
      held.userId === thread.userId,
  );
  if (
    row === undefined ||
    !taskRowChatOpens(row, readChatPowers(handle, row.id, row.hostId))
  ) {
    return false;
  }
  openThread(tile.taskId, row.id, null);
  return true;
}

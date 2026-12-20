import type { CSSProperties, ReactNode } from "react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { useThreadDisplayTitle } from "@/components/task-bots/task-panel/use-thread-display-title";
import type { ThreadStartTile } from "@/components/courier/thread-start-tile-context";
import {
  readThreadPath,
  type ThreadPath,
} from "@/components/courier/thread-path";
import { openBotChat } from "@/components/courier/thread-tile-chat";
import {
  CHAT_POWERS_ROW_LINE,
  type ChatPowers,
} from "@/lib/bots-in-tasks/chat-powers";
import {
  readChatPowers,
  useChatRowPowers,
} from "@/lib/bots-in-tasks/use-chat-powers";
import {
  NEW_THREAD_TITLE,
  openTaskChatInSidePane,
} from "@/lib/bots-in-tasks/open-task-pane";
import { displayTitle } from "@/lib/display-title";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { cn } from "@/lib/utils";

/**
 * How far in the path draws its deepest lines, in levels under the bot: a
 * deeper thread is drawn at this level too, so its title keeps its room.
 */
const PATH_LEVELS = 3;

/**
 * Where the thread was started, under its opening line: its bot, then each
 * thread down to the one it came from, each a step further in. A line opens
 * its chat where the Bots list would; an archived or set-aside thread is
 * named and opens nothing.
 */
export function CourierThreadPath(props: {
  readonly taskId: string;
  readonly chatId: string;
  readonly tile: ThreadStartTile;
  readonly path: ThreadPath;
}): ReactNode {
  const { taskId, chatId, tile, path } = props;
  const botName = displayTitle(path.bot.title, "bot");
  return (
    <nav aria-label="Started from" className="w-full min-w-0">
      <ol className="m-0 flex list-none flex-col p-0">
        <li className="flex min-w-0">
          <button
            type="button"
            aria-label={`Open bot ${botName}`}
            className={cn(PATH_LINE_CLASS, PATH_OPENS_CLASS)}
            onClick={() => {
              openBotChat({
                taskId,
                threadChatId: chatId,
                botChatId: path.bot.id,
                sessionHostId: tile.sessionHostId,
                owner: tile.owner,
                instanceId: tile.instanceId,
              });
            }}
          >
            <PathMark>
              <BotMascot
                chatId={path.bot.id}
                appearance={path.bot.appearance ?? null}
                size={14}
              />
            </PathMark>
            <PathTitle title={botName} />
          </button>
        </li>
        {path.threads.map((thread, index) => (
          <PathThreadLine
            key={thread.id}
            taskId={taskId}
            chatId={chatId}
            tile={tile}
            thread={thread}
            level={index + 1}
            runsOn={index + 1 < path.threads.length && index + 1 >= PATH_LEVELS}
          />
        ))}
      </ol>
    </nav>
  );
}

/**
 * One thread of the path, `level` levels under the bot, drawn at most
 * {@link PATH_LEVELS} in. `runsOn` when the next line is drawn at the same
 * step, so its line carries on past this one.
 */
function PathThreadLine(props: {
  readonly taskId: string;
  readonly chatId: string;
  readonly tile: ThreadStartTile;
  readonly thread: TaskChatRow;
  readonly level: number;
  readonly runsOn: boolean;
}): ReactNode {
  const { taskId, chatId, tile, thread } = props;
  const title = useThreadDisplayTitle(thread);
  const powers = useChatRowPowers(thread.id, thread.hostId);
  const step = Math.min(props.level, PATH_LEVELS);
  const lineClass = cn(
    PATH_LINE_CLASS,
    PATH_ELBOW_CLASS,
    props.runsOn && PATH_RAIL_CLASS,
  );
  const why = closedLineWhy(thread, powers);
  return (
    <li
      className="flex min-w-0 ps-(--thread-path-indent)"
      style={
        {
          "--thread-path-indent": `calc(var(--spacing) * ${String(PATH_STEP_SPACING * step)})`,
        } as CSSProperties
      }
    >
      {why === null ? (
        <button
          type="button"
          aria-label={`Open thread ${title}`}
          className={cn(lineClass, PATH_OPENS_CLASS)}
          onClick={() => {
            openPathThread({ taskId, chatId, tile, thread });
          }}
        >
          <PathMark>
            <ThreadMark className="size-3.5" />
          </PathMark>
          <PathTitle title={title} />
        </button>
      ) : (
        <div className={cn(lineClass, "text-muted-foreground")}>
          <PathMark>
            <ThreadMark className="size-3.5" />
          </PathMark>
          <PathTitle title={title} />
          <span className="sr-only">{why}</span>
        </div>
      )}
    </li>
  );
}

/**
 * Why a thread of the path opens nothing, as its line reads it out: archived,
 * or set aside. `null` for a thread that opens.
 */
function closedLineWhy(thread: TaskChatRow, powers: ChatPowers): string | null {
  if (thread.archivedAt !== null) return ", archived";
  if (powers === "set-aside") return `, ${CHAT_POWERS_ROW_LINE["set-aside"]}`;
  return null;
}

/** A line's mark, centred on its first line of text. */
function PathMark(props: { readonly children: ReactNode }): ReactNode {
  return (
    <span className="flex h-5 shrink-0 items-center">{props.children}</span>
  );
}

/** A line's name, on at most two lines. */
function PathTitle(props: { readonly title: string }): ReactNode {
  return (
    <span className="line-clamp-2 min-w-0 wrap-anywhere">{props.title}</span>
  );
}

/**
 * Opens the path's thread `thread` in the task's side pane, as a Bots list
 * row does, by the host and owner it was drawn with
 * ({@link openTaskChatInSidePane}): only while the path the task holds now
 * still names that chat, not archived and not set aside.
 */
function openPathThread(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly tile: ThreadStartTile;
  readonly thread: TaskChatRow;
}): void {
  const { taskId, thread } = input;
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return;
  const path = readThreadPath(handle.store.getState(), input);
  const row = path?.threads.find(
    (held) =>
      held.id === thread.id &&
      held.hostId === thread.hostId &&
      held.userId === thread.userId,
  );
  if (
    row === undefined ||
    row.archivedAt !== null ||
    readChatPowers(handle, row.id, row.hostId) === "set-aside"
  ) {
    return;
  }
  openTaskChatInSidePane({
    taskId,
    chatId: row.id,
    name: row.title.length === 0 ? NEW_THREAD_TITLE : row.title,
    ownerHostId: row.hostId,
    ownerUserId: row.userId,
    sessionHostId: handle.hostId,
  });
}

/**
 * One step of the path, in `--spacing` units: from a line's mark to the mark
 * of the line under it.
 */
const PATH_STEP_SPACING = 5;

/**
 * A line's box: its mark on its first line of text, and the touch height a
 * finger needs on a coarse pointer.
 */
const PATH_LINE_CLASS =
  "relative flex min-h-7 w-fit max-w-full min-w-0 items-start gap-1.5 rounded-md px-1.5 py-1 text-start text-ui-sm pointer-coarse:min-h-11 pointer-coarse:py-3";

/** A line that opens its chat. */
const PATH_OPENS_CLASS =
  "text-foreground/80 outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50";

/**
 * The elbow from the line above down to this line's mark: from just under
 * the mark of the line one step out to the middle of this line's first line.
 */
const PATH_ELBOW_CLASS =
  "before:pointer-events-none before:absolute before:-start-1.75 before:-top-1 before:h-4.5 before:w-2.5 before:rounded-es-md before:border-s-[1.5px] before:border-b-[1.5px] before:border-border pointer-coarse:before:-top-3 pointer-coarse:before:h-8.5";

/**
 * The same line carried past this one, from its elbow to its foot, to the
 * elbow of a deeper line drawn at this line's step.
 */
const PATH_RAIL_CLASS =
  "after:pointer-events-none after:absolute after:-start-1.75 after:top-3.5 after:bottom-0 after:border-s-[1.5px] after:border-border pointer-coarse:after:top-5.5";

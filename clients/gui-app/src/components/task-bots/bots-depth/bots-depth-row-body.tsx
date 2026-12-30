import type { ReactNode } from "react";
import { ChatRowIdleTime } from "@/components/epic-canvas/sidebar/chat-row-status-marks";
import {
  FailedIcon,
  NeedsYouDot,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { StatusGlyph } from "@/components/notifications/status-glyph";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { BotStateMarks } from "@/components/task-bots/task-panel/bot-state-marks";
import type { TaskThreadSummary } from "@/components/task-bots/task-panel/task-bots-model";
import { botActivityParts } from "@/components/task-bots/task-panel/task-thread-state";
import { useThreadDisplayTitle } from "@/components/task-bots/task-panel/use-thread-display-title";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { useChatRowMove } from "@/hooks/chats/use-chat-row-move";
import { displayTitle } from "@/lib/display-title";
import { useSampledNow } from "@/lib/relative-time";
import { usePausedService } from "@/stores/task-bots/paused-services-store";
import type { DepthRow } from "./bots-depth-model";

/** A bot's row: its avatar, name and state, as the panel draws them. */
export function BotRowBody(props: {
  readonly row: DepthRow;
  readonly epicId: string;
}): ReactNode {
  const { bot } = props.row;
  const move = useChatRowMove(props.epicId, bot.chat.id);
  const now = useSampledNow();
  const pausedService = usePausedService(props.epicId, bot.chat.id);
  return (
    <>
      <BotMascot
        chatId={bot.chat.id}
        appearance={bot.chat.appearance ?? null}
        taskId={null}
        size="sm"
      />
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="min-w-0 truncate text-ui-sm text-foreground">
          {displayTitle(bot.chat.title, "bot")}
        </span>
        <BotStateMarks
          state={move?.state ?? bot.state}
          activity={
            move?.activity ?? botActivityParts(bot.state, bot.chat, false, now)
          }
          pausedService={pausedService}
          className="pointer-events-none"
        />
      </span>
    </>
  );
}

/** A thread's row: its mark, name and state, as the panel draws them. */
export function ThreadRowBody(props: {
  readonly epicId: string;
  readonly row: DepthRow;
  readonly thread: TaskThreadSummary;
}): ReactNode {
  const { row } = props;
  const move = useChatRowMove(props.epicId, props.thread.chat.id);
  const thread = move?.state ?? props.thread;
  const title = useThreadDisplayTitle(row.chat);
  return (
    <>
      <ThreadMark className="size-3.5" />
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {thread.activity === "working" ? (
        <>
          <WorkingDots />
          <span className="sr-only">{move?.activity.word ?? "Working"}</span>
        </>
      ) : null}
      {thread.activity === "waiting" ? (
        <StatusGlyph
          status="background"
          className="size-3.5"
          testId={undefined}
          label="Waiting"
        />
      ) : null}
      {thread.needsYou === null ? null : (
        <>
          <NeedsYouDot />
          <span className="sr-only">Needs you</span>
        </>
      )}
      {thread.failed ? (
        <>
          <FailedIcon />
          <span className="sr-only">Failed</span>
        </>
      ) : null}
      {thread.activity === "idle" ? (
        <ChatRowIdleTime updatedAt={row.chat.updatedAt} />
      ) : null}
    </>
  );
}

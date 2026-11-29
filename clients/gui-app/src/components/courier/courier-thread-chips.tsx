import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { TaskChatTabMascot } from "@/components/task-bots/bot-mascot";
import { Button } from "@/components/ui/button";
import { useEpicStore } from "@/hooks/use-epic-store";
import { openThread } from "@/lib/bots-in-tasks/open-task-pane";
import {
  threadDisplayTitle,
  threadTitleFromText,
  viewersThreadAt,
} from "@/lib/bots-in-tasks/start-thread";
import {
  useCourierThreadSummary,
  type CourierThreadSummary,
} from "@/stores/courier/courier-thread-summary-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import { isPublishedChatTileRef } from "@/stores/epics/canvas/types";

/**
 * The person's thread opened from one bot message, under its bubble and joined
 * to it by an elbow: its title, how many messages it holds once it has any,
 * and who wrote last and what, or that nobody has yet. It opens the thread on
 * the right.
 */
export function CourierThreadChip(props: {
  readonly scope: CourierChatScope;
  readonly anchorId: string;
  /** The bubble's text, which names the thread until its first message does. */
  readonly anchorText: string;
}): ReactNode {
  const { scope, anchorId } = props;
  const thread = useEpicStore(
    useShallow((s) => {
      const chat = viewersThreadAt(s.chats.byId, scope.botChatId, anchorId);
      return chat === null
        ? null
        : {
            id: chat.id,
            title: chat.title,
            hostId: chat.hostId ?? scope.hostId,
          };
    }),
  );
  const summary = useCourierThreadSummary({
    hostId: thread?.hostId ?? null,
    chatId: thread?.id ?? "",
  });
  const inFront = useThreadInFront(scope.taskId, thread?.id ?? null);
  if (thread === null) return null;
  const count = summary?.count ?? null;
  return (
    <div className="flex w-full min-w-0 items-start">
      <span
        aria-hidden
        className="-mt-2 ml-3 h-7 w-4.5 shrink-0 rounded-bl-lg border-b-2 border-l-2 border-border"
      />
      <Button
        type="button"
        variant="card-row"
        size="card-row"
        className="ml-1.5 w-fit max-w-lg min-w-0 shrink"
        data-testid="courier-thread-chip"
        aria-current={inFront ? "true" : undefined}
        onClick={() => {
          openThread(scope.taskId, thread.id);
        }}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-center gap-2.5">
            <span className="min-w-0 truncate font-semibold text-foreground">
              {threadDisplayTitle(thread.title, props.anchorText)}
            </span>
            <span className="flex shrink-0 items-center gap-0.5 text-ui-xs font-semibold text-primary">
              {count === null || count === 0 ? null : messageCountLabel(count)}
              <ChevronRight className="size-3.5" aria-hidden />
            </span>
          </span>
          {summary === null ? null : (
            <ThreadChipNewest scope={scope} summary={summary} />
          )}
        </span>
      </Button>
    </div>
  );
}

/**
 * Who wrote last in the thread, and what; or that nobody has yet, said only
 * when the whole thread is loaded and holds nothing.
 */
function ThreadChipNewest(props: {
  readonly scope: CourierChatScope;
  readonly summary: CourierThreadSummary;
}): ReactNode {
  const newest = props.summary.newest;
  if (newest === null) {
    return props.summary.count === 0 ? (
      <span className="truncate text-ui-xs text-muted-foreground">
        Started by you. No replies yet.
      </span>
    ) : null;
  }
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
      {newest.author === "bot" ? (
        <TaskChatTabMascot chatId={props.scope.botChatId} />
      ) : null}
      {newest.author === "someone" ? null : (
        <b className="shrink-0 font-semibold text-foreground/80">
          {newest.author === "you" ? "You" : props.scope.botName}
        </b>
      )}
      <span className="min-w-0 flex-1 truncate">
        {threadTitleFromText(newest.text)}
      </span>
      {newest.at === null ? null : (
        <span className="shrink-0 tabular-nums">
          {courierClockLabel(newest.at)}
        </span>
      )}
    </span>
  );
}

/** Whether `chatId` is the tab in front in the task's threads pane. */
function useThreadInFront(taskId: string, chatId: string | null): boolean {
  return useEpicCanvasStore((s) => {
    if (chatId === null) return false;
    const tabId = s.resolveTabIdForEpic(taskId);
    const canvas = tabId === null ? undefined : s.canvasByTabId[tabId];
    if (canvas === undefined) return false;
    const pane = findPaneByRole(canvas.root, "threads");
    if (pane === null || pane.activeTabId === null) return false;
    const tile = canvas.tilesByInstanceId[pane.activeTabId];
    if (tile === undefined) return false;
    return isPublishedChatTileRef(tile)
      ? tile.chatId === chatId
      : tile.type === "chat" && tile.id === chatId;
  });
}

function messageCountLabel(count: number): string {
  return count === 1 ? "1 Message" : `${count} Messages`;
}

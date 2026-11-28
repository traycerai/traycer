import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { TaskChatTabMascot } from "@/components/task-bots/bot-mascot";
import { Button } from "@/components/ui/button";
import { useEpicStore } from "@/hooks/use-epic-store";
import { openThread } from "@/lib/bots-in-tasks/open-task-pane";
import { threadTitleFromText } from "@/lib/bots-in-tasks/start-thread";
import { useCourierThreadSummary } from "@/stores/courier/courier-thread-summary-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

const NEW_THREAD_TITLE = "New thread";

/**
 * The person's threads opened from one bot message, under its bubble, oldest
 * first. Each opens its thread on the right.
 */
export function CourierThreadChips(props: {
  readonly scope: CourierChatScope;
  readonly anchorId: string;
}): ReactNode {
  const { scope, anchorId } = props;
  const threadIds = useEpicStore(
    useShallow((s) => threadsAnchoredAt(s, scope.botChatId, anchorId)),
  );
  if (threadIds.length === 0) return null;
  return (
    <div className="flex w-full max-w-lg flex-col gap-1.5">
      {threadIds.map((threadId) => (
        <CourierThreadChip key={threadId} scope={scope} threadId={threadId} />
      ))}
    </div>
  );
}

function threadsAnchoredAt(
  s: OpenEpicState,
  botChatId: string,
  anchorId: string,
): string[] {
  return Object.values(s.chats.byId)
    .filter(
      (chat) =>
        chat.threadOf === botChatId &&
        chat.anchorMessageId === anchorId &&
        chat.ownedByViewer &&
        chat.archivedAt === null,
    )
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((chat) => chat.id);
}

function CourierThreadChip(props: {
  readonly scope: CourierChatScope;
  readonly threadId: string;
}): ReactNode {
  const { scope, threadId } = props;
  const thread = useEpicStore(
    useShallow((s) =>
      Object.hasOwn(s.chats.byId, threadId)
        ? {
            title: s.chats.byId[threadId].title,
            createdAt: s.chats.byId[threadId].createdAt,
          }
        : null,
    ),
  );
  const summary = useCourierThreadSummary(threadId);
  if (thread === null) return null;
  const newest = summary?.newest ?? null;
  return (
    <Button
      type="button"
      variant="card-row"
      size="card-row"
      className="w-full"
      data-testid="courier-thread-chip"
      onClick={() => {
        openThread(scope.taskId, threadId);
      }}
    >
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-semibold text-foreground">
            {thread.title.length === 0 ? NEW_THREAD_TITLE : thread.title}
          </span>
          <span className="flex shrink-0 items-center text-ui-xs text-muted-foreground">
            {summary === null ? null : messageCountLabel(summary.count)}
            <ChevronRight className="size-3.5" aria-hidden />
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
          {newest === null || newest.mine ? null : (
            <TaskChatTabMascot chatId={scope.botChatId} />
          )}
          <b className="shrink-0 font-semibold text-foreground">
            {newest === null || newest.mine ? "You" : scope.botName}
          </b>
          <span className="min-w-0 flex-1 truncate">
            {newest === null
              ? "Started this thread"
              : threadTitleFromText(newest.text)}
          </span>
          <span className="shrink-0 tabular-nums">
            {courierClockLabel(newest?.at ?? thread.createdAt)}
          </span>
        </span>
      </span>
    </Button>
  );
}

function messageCountLabel(count: number): string {
  return count === 1 ? "1 Message" : `${count} Messages`;
}

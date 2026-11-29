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

/**
 * The person's thread opened from one bot message, under its bubble. It
 * opens the thread on the right.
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
            createdAt: chat.createdAt,
            hostId: chat.hostId ?? scope.hostId,
          };
    }),
  );
  const summary = useCourierThreadSummary({
    hostId: thread?.hostId ?? null,
    chatId: thread?.id ?? "",
  });
  if (thread === null) return null;
  return (
    <div className="flex w-full max-w-lg">
      <Button
        type="button"
        variant="card-row"
        size="card-row"
        className="w-full"
        data-testid="courier-thread-chip"
        onClick={() => {
          openThread(scope.taskId, thread.id);
        }}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-semibold text-foreground">
              {threadDisplayTitle(thread.title, props.anchorText)}
            </span>
            <span className="flex shrink-0 items-center text-ui-xs text-muted-foreground">
              {summary === null || summary.count === null
                ? null
                : messageCountLabel(summary.count)}
              <ChevronRight className="size-3.5" aria-hidden />
            </span>
          </span>
          {summary === null ? null : (
            <ThreadChipNewest
              scope={scope}
              summary={summary}
              createdAt={thread.createdAt}
            />
          )}
        </span>
      </Button>
    </div>
  );
}

/** Who wrote last in the thread, and what; or that nobody has replied yet. */
function ThreadChipNewest(props: {
  readonly scope: CourierChatScope;
  readonly summary: CourierThreadSummary;
  readonly createdAt: number;
}): ReactNode {
  const newest = props.summary.newest;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
      {newest === null ? (
        <span className="min-w-0 flex-1 truncate">
          Started by you. No replies yet.
        </span>
      ) : (
        <>
          {newest.author === "bot" ? (
            <TaskChatTabMascot chatId={props.scope.botChatId} />
          ) : null}
          {newest.author === "someone" ? null : (
            <b className="shrink-0 font-semibold text-foreground">
              {newest.author === "you" ? "You" : props.scope.botName}
            </b>
          )}
          <span className="min-w-0 flex-1 truncate">
            {threadTitleFromText(newest.text)}
          </span>
        </>
      )}
      <span className="shrink-0 tabular-nums">
        {courierClockLabel(newest?.at ?? props.createdAt)}
      </span>
    </span>
  );
}

function messageCountLabel(count: number): string {
  return count === 1 ? "1 Message" : `${count} Messages`;
}

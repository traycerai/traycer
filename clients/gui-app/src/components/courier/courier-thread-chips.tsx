import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import { threadChipWords } from "@/components/courier/courier-thread-chip-words";
import { courierThreadFindUnitId } from "@/components/courier/courier-find-units";
import { useCourierBubbleTimeLabel } from "@/components/courier/courier-time-label";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  formatFullTimestamp,
  hasRenderableMessageTime,
} from "@/lib/relative-time";
import { PersonAvatar } from "@/components/identity/person-avatar";
import { TaskChatTabMascot } from "@/components/task-bots/bot-mascot";
import { useTaskChatNameDrag } from "@/components/task-bots/task-panel/use-task-panel-chat-drag";
import { Button } from "@/components/ui/button";
import { useThreadStarter } from "@/components/courier/thread-starter";
import { useMentionNamesInText } from "@/hooks/composer/use-mention-names-in-text";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useAuthStore, type AuthProfile } from "@/stores/auth/auth-store";
import { openThread } from "@/lib/bots-in-tasks/open-task-pane";
import {
  viewerThreadsAt,
  threadPreviewLine,
} from "@/lib/bots-in-tasks/start-thread";
import { cn } from "@/lib/utils";
import {
  useCourierThreadSummary,
  type CourierThreadNewest,
  type CourierThreadSender,
  type CourierThreadSummary,
} from "@/stores/courier/courier-thread-summary-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import { isPublishedChatTileRef } from "@/stores/epics/canvas/types";

/**
 * The row's direction, the elbow and the chip's gap from it, per bubble side: a
 * person's bubble sits at the end, so its elbow drops from the end edge and
 * turns back into the chip's end edge.
 */
const CHIP_ALIGN = {
  start: { row: null, elbow: "ms-3 rounded-es-lg border-s-2", chip: "ms-1.5" },
  end: {
    row: "flex-row-reverse",
    elbow: "me-3 rounded-ee-lg border-e-2",
    chip: "me-1.5",
  },
} as const;

/**
 * The person's thread opened from one message, under its bubble and joined to
 * it by an elbow on the bubble's side: its title, how many messages it holds
 * once it has any, and who wrote last and what, or that nobody has yet. It
 * opens the thread on the right.
 */
export function CourierThreadChip(props: {
  readonly scope: CourierChatScope;
  readonly anchorId: string;
  readonly align: "start" | "end";
}): ReactNode {
  const { scope, anchorId } = props;
  const threads = useEpicStore(
    useShallow((s) => viewerThreadsAt(s.chats.byId, scope.botChatId, anchorId)),
  );
  return threads.map((thread) => (
    <ThreadChip
      key={thread.id}
      thread={thread}
      scope={scope}
      align={props.align}
    />
  ));
}

function ThreadChip(props: {
  thread: ChatProjection;
  scope: CourierChatScope;
  align: "start" | "end";
}): ReactNode {
  const { thread, scope } = props;
  const summary = useCourierThreadSummary({
    hostId: thread.hostId,
    chatId: thread.id,
  });
  const newestLine = useMentionNamesInText(
    threadPreviewLine(summary?.newest?.text ?? ""),
    "dropped",
  );
  const words = threadChipWords(thread, newestLine);
  const inFront = useThreadInFront(scope.taskId, thread.id);
  const count = summary?.count ?? null;
  const side = CHIP_ALIGN[props.align];
  const { setNodeRef, onPointerDown, cursorClass } = useTaskChatNameDrag({
    chatId: thread.id,
    hostId: thread.hostId,
    jump: null,
  });
  return (
    <div
      data-chat-find-unit={courierThreadFindUnitId(thread.id)}
      className={cn("flex w-full min-w-0 items-start", side.row)}
    >
      <span
        aria-hidden
        className={cn(
          "-mt-2 h-7 w-5.5 shrink-0 border-b-2 border-border",
          side.elbow,
        )}
      />
      <Button
        ref={setNodeRef}
        onPointerDown={onPointerDown}
        type="button"
        variant="card-row"
        size="thread-chip"
        className={cn("w-fit max-w-lg min-w-0 shrink", side.chip, cursorClass)}
        data-testid="courier-thread-chip"
        data-find-include="true"
        aria-current={inFront ? "true" : undefined}
        onClick={() => {
          openThread(scope.taskId, thread.id, null);
        }}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-center gap-2.5">
            <span className="min-w-0 truncate font-semibold text-foreground">
              {words.title}
            </span>
            <span
              data-find-skip=""
              className="flex shrink-0 items-center gap-0.5 text-ui-sm font-semibold text-info-foreground"
            >
              {count === null || count === 0 ? null : messageCountLabel(count)}
              <ChevronRight className="size-3.5" aria-hidden />
            </span>
          </span>
          {summary === null ? null : (
            <ThreadChipNewest
              threadId={thread.id}
              scope={scope}
              summary={summary}
              words={words.newest}
            />
          )}
        </span>
      </Button>
    </div>
  );
}

/**
 * Who wrote last in the thread, by picture and name, and what; or that nobody
 * has yet, said only when the whole thread is loaded and holds nothing.
 */
function ThreadChipNewest(props: {
  readonly threadId: string;
  readonly scope: CourierChatScope;
  readonly summary: CourierThreadSummary;
  readonly words: string;
}): ReactNode {
  const newest = props.summary.newest;
  if (newest === null) {
    return props.summary.count === 0 ? (
      <span
        data-find-skip=""
        className="truncate text-ui-xs text-muted-foreground"
      >
        <ThreadChipStarter threadId={props.threadId} />
        No replies yet.
      </span>
    ) : null;
  }
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
      <ThreadChipAuthor scope={props.scope} newest={newest} />
      <span className="min-w-0 flex-1 truncate">{props.words}</span>
      {newest.at === null ? null : <ThreadChipTime at={newest.at} />}
    </span>
  );
}

/** The newest message's Slack-style timestamp on a thread chip. */
function ThreadChipTime(props: { readonly at: number }): ReactNode {
  const valid = hasRenderableMessageTime(props.at);
  const label = useCourierBubbleTimeLabel(valid ? props.at : null);
  if (label === null) return null;
  return (
    <span data-find-skip="" className="shrink-0 tabular-nums">
      <TooltipWrapper
        label={formatFullTimestamp(props.at)}
        side="top"
        sideOffset={6}
        align="end"
      >
        <time dateTime={new Date(props.at).toISOString()}>{label}</time>
      </TooltipWrapper>
    </span>
  );
}

/** Who started a thread nobody has written in yet, where that is known. */
function ThreadChipStarter(props: { readonly threadId: string }): ReactNode {
  const starter = useThreadStarter(props.threadId, null);
  if (starter === null) return null;
  return `Started by ${starter.kind === "you" ? "you" : starter.name}. `;
}

/** The newest message's writer: the bot's mascot, or a person's picture, and the name. */
function ThreadChipAuthor(props: {
  readonly scope: CourierChatScope;
  readonly newest: CourierThreadNewest;
}): ReactNode {
  const profile = useAuthStore((state) => state.profile);
  const { newest } = props;
  if (newest.author === "bot") {
    return (
      <>
        <TaskChatTabMascot chatId={props.scope.botChatId} />
        <ThreadChipName name={props.scope.botName} />
      </>
    );
  }
  if (newest.author === "external") {
    const name = newest.sender === null ? "" : newest.sender.name;
    return name.length === 0 ? null : <ThreadChipName name={name} />;
  }
  const person =
    newest.author === "someone" ? newest.sender : viewerAsSender(profile);
  if (person === null) return <ThreadChipName name="You" />;
  return (
    <>
      <PersonAvatar
        userId={person.userId}
        name={person.name}
        avatarUrl={person.avatarUrl}
        size="xs"
      />
      {person.name.length === 0 ? null : <ThreadChipName name={person.name} />}
    </>
  );
}

function viewerAsSender(
  profile: AuthProfile | null,
): CourierThreadSender | null {
  if (profile === null) return null;
  return {
    userId: profile.userId,
    name: profile.userName,
    avatarUrl: profile.avatarUrl ?? null,
  };
}

/**
 * Who wrote last, kept to half the line so a long bot name truncates rather
 * than pushing the line past the chip. Find leaves it out, as it does the
 * name above a message: it would match on every chip the bot wrote last in.
 */
function ThreadChipName(props: { readonly name: string }): ReactNode {
  return (
    <b
      data-find-skip=""
      className="min-w-0 max-w-1/2 truncate font-semibold text-foreground/80"
    >
      {props.name}
    </b>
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

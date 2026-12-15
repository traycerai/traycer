import {
  SidebarChatSharingContext,
  useChatSharingValue,
} from "@/components/epic-canvas/sidebar/chat-row-actions";
import { ManagedThreadRow } from "./thread-row-manage";
import { useId, type ReactNode } from "react";
import { Lock } from "lucide-react";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  CHAT_POWERS_ROW_LINE,
  SET_ASIDE_REPORT_CONTEXT,
  type ChatPowers,
} from "@/lib/bots-in-tasks/chat-powers";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { useMentionNamesInText } from "@/hooks/composer/use-mention-names-in-text";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { Button } from "@/components/ui/button";
import {
  openThread,
  threadPreviewLine,
  threadPreviewTitle,
} from "@/lib/bots-in-tasks";
import { displayTitle } from "@/lib/display-title";
import { useSampledNow } from "@/lib/relative-time";
import {
  useTaskPanelStore,
  useTaskThreadFilter,
  type TaskThreadFilter,
} from "@/stores/task-bots/task-panel-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  useCourierThreadSummary,
  type CourierThreadNewest,
} from "@/stores/courier/courier-thread-summary-store";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { TaskBotSummary, TaskThreadSummary } from "./task-bots-model";
import {
  PanelEmpty,
  PanelGroupHeading,
  PanelNeedsYouDot,
  PanelRow,
} from "./task-panel-parts";
import {
  inMyThreads,
  panelTimeLabel,
  threadUnread,
  newestStartedFirst,
} from "./task-thread-state";
import { usePanelNodeReveal } from "./use-panel-node-reveal";
import { useTaskPanelChatDrag } from "./use-task-panel-chat-drag";
import { TeammateThreadGroups } from "./task-panel-teammate-rows";
import { useTeammateThreadsListed } from "./use-teammate-task-bots";
import { useInFrontOnCanvas } from "./use-task-bots";
import { useThreadDisplayTitle } from "./use-thread-display-title";

const FILTER_LABELS: Readonly<Record<TaskThreadFilter, string>> = {
  mine: "My threads",
  all: "All threads",
};

/**
 * Its rows' sharing entries read the task's sharing facts, resolved once for
 * the list.
 */
export function TaskPanelThreadsTab(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
}): ReactNode {
  const chatSharing = useChatSharingValue(props.epicId);
  return (
    <SidebarChatSharingContext.Provider value={chatSharing}>
      <ThreadsTabBody {...props} />
    </SidebarChatSharingContext.Provider>
  );
}

/** The task's threads, grouped by the bot each branched from. */
function ThreadsTabBody(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
}): ReactNode {
  const filter = useTaskThreadFilter(props.tabId);
  const setThreadFilter = useTaskPanelStore((state) => state.setThreadFilter);
  // The phone layout opens a message's actions on a tap, not a hover, as
  // `CourierBubbleLine` does.
  const tap = useIsMobileViewport();
  const byChatId = useThreadReadStore((state) => state.byChatId);
  const viewerId = useThreadReadStore((state) => state.viewerId);
  const readState = { byChatId };
  const now = useSampledNow();
  const groups = props.bots
    .map((bot) => ({
      bot,
      threads: newestStartedFirst(
        filter === "mine"
          ? bot.threads.filter((thread) => inMyThreads(thread, viewerId))
          : bot.threads,
      ),
    }))
    .filter((group) => group.threads.length > 0);
  const region = usePanelNodeReveal<HTMLDivElement>(groups, "threads");
  const listId = useId();
  // A teammate's threads are listed under All threads only: the person
  // started none of them.
  const teammateThreads = useTeammateThreadsListed();
  const teammateGroupsShown = filter === "all" && teammateThreads;
  return (
    <div
      ref={region}
      className="flex flex-col"
      data-testid="task-panel-threads"
    >
      <div
        role="group"
        aria-label="Which threads"
        className="flex gap-1.5 px-2"
      >
        {(["mine", "all"] as const).map((value) => (
          <Button
            key={value}
            type="button"
            variant="muted-outline"
            size="pill"
            aria-pressed={filter === value}
            aria-controls={listId}
            onClick={() => {
              setThreadFilter(props.tabId, value);
            }}
          >
            {FILTER_LABELS[value]}
          </Button>
        ))}
      </div>
      <div id={listId} className="flex flex-col">
        {groups.length === 0 && !teammateGroupsShown ? (
          <PanelEmpty
            text={
              props.bots.some((bot) => bot.threads.length > 0) ||
              teammateThreads
                ? "No threads here. All threads shows the rest."
                : `No threads yet. Start one with New thread in a bot's menu, or ${tap ? "tap" : "hover"} a message and choose Create thread.`
            }
            action={null}
          />
        ) : (
          groups.map(({ bot, threads }) => (
            <div key={bot.chat.id} className="flex flex-col">
              <PanelGroupHeading
                lead={
                  <TaskChatMark
                    chat={{
                      chatId: bot.chat.id,
                      ownerUserId: null,
                      hostId: bot.chat.hostId,
                    }}
                    className="size-3.5"
                    fallback={null}
                  />
                }
                label={displayTitle(bot.chat.title, "bot")}
                count={threads.length}
                add={null}
                end={null}
              />
              {threads.map((thread) => (
                <ThreadRow
                  key={thread.chat.id}
                  epicId={props.epicId}
                  tabId={props.tabId}
                  bot={bot}
                  thread={thread}
                  unread={threadUnread(readState, thread)}
                  time={panelTimeLabel(thread.chat.updatedAt, now)}
                />
              ))}
            </div>
          ))
        )}
        {teammateGroupsShown ? (
          <TeammateThreadGroups epicId={props.epicId} />
        ) : null}
      </div>
    </div>
  );
}

function ThreadRow(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly bot: TaskBotSummary;
  readonly thread: TaskThreadSummary;
  readonly unread: boolean;
  readonly time: string;
}): ReactNode {
  const { bot, thread } = props;
  const external = useEpicStore((state) =>
    thread.chat.hostId !== null &&
    Object.hasOwn(state.chats.byId, thread.chat.id) &&
    state.chats.byId[thread.chat.id].hostId === thread.chat.hostId &&
    state.chats.byId[thread.chat.id].userId === thread.chat.userId
      ? (state.chats.byId[thread.chat.id].external ?? null)
      : null,
  );
  // A row that names no owner is the session's, as its conversation keys it.
  const sessionHostId = useOpenEpicHandle().hostId;
  const title = useThreadDisplayTitle({
    epicId: props.epicId,
    thread: thread.chat,
    bot: bot.chat,
    sessionHostId,
  });
  // Known only for a thread drawn in this window; nothing shows until then.
  const newest =
    useCourierThreadSummary({
      hostId: thread.chat.hostId ?? sessionHostId,
      chatId: thread.chat.id,
    })?.newest ?? null;
  const newestText = threadPreviewTitle(
    useMentionNamesInText(threadPreviewLine(newest?.text ?? ""), "dropped"),
  );
  const inFront = useInFrontOnCanvas([thread.chat.id]);
  const powers = useChatRowPowers(thread.chat.id, thread.chat.hostId);
  const drag = useTaskPanelChatDrag({
    epicId: props.epicId,
    viewTabId: props.tabId,
    sessionHostId,
    chat: thread.chat,
    rowKind: "thread",
    label: title,
  });
  // Set aside: it does not open, and Report is all it offers.
  if (powers === "set-aside") {
    return (
      <div
        data-testid="task-panel-threads-row"
        data-chat-powers={powers}
        className="flex w-full min-w-0 items-start gap-2.5 rounded-lg px-2 py-1.5"
      >
        <span className="mt-0.5 flex shrink-0 text-muted-foreground">
          <Lock className="size-3.5" aria-hidden />
          {external === null ? null : (
            <ExternalProviderMark provider={external.provider} />
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="min-w-0 truncate text-ui-sm text-foreground">
            {title}
          </span>
          <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
            {CHAT_POWERS_ROW_LINE[powers]}
          </span>
        </span>
        <ReportIssueAction
          context={SET_ASIDE_REPORT_CONTEXT}
          presentation="icon"
          variant="muted"
          className={undefined}
        />
      </div>
    );
  }
  const readOnly = powers !== "full";
  return (
    <ManagedThreadRow
      epicId={props.epicId}
      tabId={props.tabId}
      chatId={thread.chat.id}
      chatTitle={thread.chat.title}
      displayTitle={title}
      className=""
    >
      <PanelRow
        notice={null}
        subtitleLines="two"
        drag={drag}
        testId="task-panel-threads-row"
        nodeId={thread.chat.id}
        lead={
          readOnly || external !== null ? (
            <span className="flex items-center gap-1">
              {readOnly ? <Lock className="size-3.5" aria-hidden /> : null}
              {external === null ? null : (
                <ExternalProviderMark provider={external.provider} />
              )}
            </span>
          ) : null
        }
        title={title}
        bold={props.unread}
        subtitle={threadRowSubtitle(powers, newest, newestText, bot.chat.title)}
        right={
          // The row's "…" takes this place while it shows: on hover or focus,
          // and always where a finger points, beside it.
          <span className="flex items-center gap-1.5 transition-opacity group-hover/tree-item:opacity-0 group-focus-within/tree-item:opacity-0 pointer-coarse:me-8 pointer-coarse:group-hover/tree-item:opacity-100 pointer-coarse:group-focus-within/tree-item:opacity-100">
            {thread.needsYou ? <PanelNeedsYouDot /> : null}
            <span>{props.time}</span>
          </span>
        }
        active={inFront}
        onClick={() => {
          openThread(props.epicId, thread.chat.id);
        }}
      />
    </ManagedThreadRow>
  );
}

/** Why the thread is read-only while the task's chats are updated, else its newest message. */
function threadRowSubtitle(
  powers: ChatPowers,
  newest: CourierThreadNewest | null,
  newestText: string,
  botTitle: string,
): string | null {
  if (powers !== "full") return CHAT_POWERS_ROW_LINE[powers];
  return newest === null ? null : newestLine(newest, newestText, botTitle);
}

/**
 * The newest message as `text`, its preview, credited to whoever the summary
 * knows wrote it: the person, the bot, or an external sender. A teammate's
 * message carries no name, rather than the bot's.
 */
function newestLine(
  newest: CourierThreadNewest,
  text: string,
  botTitle: string,
): string {
  if (newest.author === "you") return `You: ${text}`;
  if (newest.author === "bot")
    return `${displayTitle(botTitle, "bot")}: ${text}`;
  if (newest.author === "external") {
    const name = newest.sender === null ? "" : newest.sender.name;
    return name.length === 0 ? text : `${name}: ${text}`;
  }
  return text;
}

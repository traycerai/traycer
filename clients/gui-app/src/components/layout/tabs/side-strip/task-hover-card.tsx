import { useChatRowMove } from "@/hooks/chats/use-chat-row-move";
import { useTaskDrawerUnavailable } from "./use-task-drawer-unavailable";
import { useMemo, useSyncExternalStore, type ReactNode } from "react";
import {
  ChevronRight,
  Layers,
  Lock,
  Maximize2,
  MoreHorizontal,
  Plus,
  X,
} from "lucide-react";
import { ThreadGlyph } from "@/components/task-bots/thread-glyph";
import { useStore } from "zustand";
import { TaskCardStatus } from "./task-card-status";
import type { TaskListBadgeColor } from "./task-list-grouping";
import { useTaskListInDrawer } from "./task-list-in-drawer";
import {
  BotNameBesideMarks,
  BotStateMarks,
} from "@/components/task-bots/task-panel/bot-state-marks";
import type { SideTabRowClose } from "./side-tab-row";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { FactoryBadge } from "@/components/task-bots/factory-badge";
import { OrganizationLabelChip } from "@/components/organization/organization-metadata";
import {
  useAddBotAction,
  botStartsThreads,
} from "@/components/task-bots/task-panel-actions";
import {
  needsYouByChat,
  summarizeTaskBots,
  taskChatRowOf,
  threadsOf,
  type TaskBotState,
  type TaskBotSummary,
  type TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import {
  openBotTab,
  showTaskPanel,
  showTaskPanelThreads,
  useTaskPanelViewReachable,
} from "@/components/task-bots/task-panel/task-panel-open";
import { PanelIconButton } from "@/components/task-bots/task-panel/task-panel-parts";
import { TaskChatIndicatorScope } from "@/components/task-bots/task-panel/task-chat-indicator-scope";
import {
  useMeetThreads,
  useTaskChatFailures,
  useTaskChatUnreadReplies,
} from "@/components/task-bots/task-panel/use-task-bots";
import { whenTaskChatReady } from "@/components/task-bots/task-panel/when-task-chat-ready";
import {
  botCardActivityParts,
  type BotActivityParts,
  startedByViewer,
} from "@/components/task-bots/task-panel/task-thread-state";
import { Skeleton } from "@/components/ui/skeleton";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostQuery } from "@/hooks/host/use-host-query";
import {
  drawnTaskLabels,
  useTaskOrganization,
} from "@/hooks/organization/organization-context";
import { displayTitle } from "@/lib/display-title";
import {
  censusOf,
  startFreshThread,
  type TaskChatCensus,
} from "@/lib/bots-in-tasks";
import {
  CHAT_POWERS_ROW_LINE,
  chatPowers,
  omitsTeamMigrationLine,
  type ChatPowers,
} from "@/lib/bots-in-tasks/chat-powers";
import { readChatPowersFacts } from "@/lib/bots-in-tasks/use-chat-powers";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useSampledNow } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import { isChatVisibleToUser } from "@/stores/epics/open-epic/projection-helpers";
import { taskAsDrawn } from "@/stores/epics/open-epic/chats-ahead";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useNeedsYouPrompts } from "@/stores/task-bots/needs-you-prompts";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import { usePausedService } from "@/stores/task-bots/paused-services-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";

/** The most bots the card lists before "N more bots". */
const CARD_BOT_LIMIT = 4;

/**
 * How urgent a bot is, for choosing the card's bots when there are more than
 * it lists: the first of needs you, failed, working, waiting, else resting.
 */
function urgencyRank(state: TaskBotState): number {
  if (state.needsYou !== null) return 0;
  if (state.failed) return 1;
  if (state.activity === "working") return 2;
  if (state.activity === "waiting") return 3;
  return 4;
}

interface TaskCardTask {
  readonly id: string;
  readonly title: string;
  /** Activates the task, as clicking its row does. */
  readonly onOpen: () => void;
  /**
   * The computer that serves the task when it opens, which a closed task's
   * card reads from; `null` for the one the app is on.
   */
  readonly servingHostId: string | null;
  /** The open tab the card is for, whose session its status foot reads; `null` for a row with no tab. */
  readonly tabId: string | null;
  /** A factory's badge, beside its name; `null` for a task. */
  readonly factoryBadge: { readonly color: TaskListBadgeColor | null } | null;
  /**
   * The environment the task is in, drawn under its name; `null` where that
   * says nothing: the person has one environment, a heading of the list
   * already names it, or the task is shared with them.
   */
  readonly environmentName: string | null;
  /** The row's close, which the card draws where the row does not; `null` when the row cannot be closed here. */
  readonly close: SideTabRowClose | null;
  /** The row's pings in words (`TaskCountWords`), under the task's name; `null` with none. */
  readonly counts: ReactNode;
}

/**
 * The card beside a task row: the task's bots and their states, and at its
 * foot the task's sync status and status actions. An open task reads its own
 * store; any other task reads its chat records when hovered.
 */
export function TaskHoverCard(props: {
  readonly task: TaskCardTask;
}): ReactNode {
  const registry = getOpenEpicRegistry();
  const taskId = props.task.id;
  const handle = useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.peek(taskId),
    () => null,
  );
  if (handle === null) return <ClosedTaskCard task={props.task} />;
  return <OpenTaskCard task={props.task} handle={handle} />;
}

/** A task that is not open names no chat its computer could not check. */
const NO_UNCHECKED_CHATS: ReadonlyArray<string> = [];

function OpenTaskCard(props: {
  readonly task: TaskCardTask;
  readonly handle: OpenEpicStoreHandle;
}): ReactNode {
  const chats = useStore(
    props.handle.store,
    (state) => taskAsDrawn(state).chats,
  );
  const migrationResult = useStore(
    props.handle.store,
    (state) => state.chatMigration.result,
  );
  const census = useStore(props.handle.store, (state) =>
    taskChatCensus(taskAsDrawn(state)),
  );
  // An empty store is not an empty task until the bot list has answered.
  const listAnswered = useStore(
    props.handle.store,
    (state) => taskAsDrawn(state).chatRecordListAuthoritative,
  );
  const listFailed = useStore(
    props.handle.store,
    (state) => state.chatRecordListFailed,
  );
  // A computer too old to give the list has its chats in the task itself, so
  // a failed list says nothing about whether there are any.
  const listUnsupported =
    useHostMethodSupport(props.handle.hostId, "epic.listChatRecords") === false;
  const starters = useStore(
    props.handle.store,
    (state) => taskAsDrawn(state).chatRecordStarters,
  );
  const rows = useMemo(() => {
    const list: TaskChatRow[] = [];
    for (const id of chats.allIds) {
      if (Object.hasOwn(chats.byId, id))
        list.push(taskChatRowOf(chats.byId[id], starters));
    }
    return list;
  }, [chats, starters]);
  return (
    <TaskCardView
      task={props.task}
      chats={rows}
      census={census}
      loading={!listAnswered && !listFailed && !listUnsupported}
      unavailable={listUnsupported ? false : listFailed}
      sessionHostId={props.handle.hostId}
      migrationResult={migrationResult}
    />
  );
}

function ClosedTaskCard(props: { readonly task: TaskCardTask }): ReactNode {
  const viewerId = useCloudChatViewerId();
  const client = useHostClientForHostId(props.task.servingHostId);
  const effectiveHostId = useEffectiveHostId();
  const hostId = props.task.servingHostId ?? effectiveHostId;
  const records = useHostQuery({
    // Its own cache slot: the open task's record list keeps a different shape
    // under the same method.
    cacheKeyIdentity: [viewerId, "task-hover-card"],
    client,
    method: "epic.listChatRecords",
    params: {
      epicId: props.task.id,
      hasDocReplica: false,
      knownRevision: null,
    },
    options: { enabled: viewerId.length > 0, staleTime: 10_000 },
  });
  const rows = useMemo(() => {
    const data = records.data;
    if (data === undefined || data.kind !== "snapshot") return [];
    const list: TaskChatRow[] = [];
    for (const chat of data.chats) {
      // The open task's projection admits and stamps a row by this one
      // decision, so a thread counts the same whether the task is open.
      const ownedByViewer = isChatVisibleToUser(
        chat.origin,
        chat.ownerUserId,
        viewerId,
        viewerId,
      );
      if (!ownedByViewer) continue;
      list.push({
        id: chat.chatId,
        title: chat.title,
        parentId: chat.parentChatId,
        threadOf:
          chat.threadOf === undefined || chat.threadOf.length === 0
            ? null
            : chat.threadOf,
        chatKind: chat.chatKind ?? null,
        parentKind: chat.parentKind,
        appearance: chat.appearance,
        createdAt: chat.createdAt,
        updatedAt: chat.updatedAt,
        archivedAt: chat.archived ? (chat.archivedAt ?? chat.updatedAt) : null,
        ownedByViewer,
        hostId: chat.originHostId,
        userId: chat.ownerUserId,
        starterUserId: chat.starterUserId ?? null,
        pendingMove: chat.pendingMove,
        firstMessageAt: chat.firstMessageAt,
        anchorMessageId: chat.anchorMessageId,
      });
    }
    return list;
  }, [records.data, viewerId]);
  const census = useMemo(
    () =>
      censusOf({
        chatIds: rows.map((row) => row.id),
        uncheckedChatIds: NO_UNCHECKED_CHATS,
      }),
    [rows],
  );
  // The viewer is unknown only while the app starts, so the card waits for
  // it. A query that cannot run for want of a computer to ask has nothing on
  // the way, so it reads as unavailable rather than loading.
  const viewerKnown = viewerId.length > 0;
  const data = records.data;
  const fetching = records.fetchStatus === "fetching";
  const unavailable =
    viewerKnown &&
    (client === null ||
      records.isError ||
      (data === undefined ? !fetching : data.kind !== "snapshot"));
  return (
    <TaskCardView
      task={props.task}
      chats={rows}
      census={census}
      loading={!viewerKnown || (data === undefined && fetching)}
      unavailable={unavailable}
      sessionHostId={hostId ?? ""}
      migrationResult={null}
    />
  );
}

function openBotWhenReady(task: TaskCardTask, bot: TaskChatRow): void {
  task.onOpen();
  whenTaskChatReady(
    task.id,
    bot.id,
    (handle, chat) => {
      openBotTab(
        task.id,
        taskChatRowOf(chat, handle.store.getState().chatRecordStarters),
        handle.hostId,
        null,
      );
    },
    {
      message: `Couldn't open ${displayTitle(bot.title, "bot")}: the task took too long to load.`,
      retry: () => {
        openBotWhenReady(task, bot);
      },
    },
  );
}

function startThreadWhenReady(task: TaskCardTask, bot: TaskChatRow): void {
  task.onOpen();
  whenTaskChatReady(
    task.id,
    bot.id,
    () => {
      startFreshThread(task.id, bot.id);
    },
    {
      message: `Couldn't start a thread with ${displayTitle(bot.title, "bot")}: the task took too long to load.`,
      retry: () => {
        startThreadWhenReady(task, bot);
      },
    },
  );
}

interface TaskCardViewProps {
  readonly task: TaskCardTask;
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly census: TaskChatCensus;
  readonly loading: boolean;
  /** The task's computer could not be reached or could not answer. */
  readonly unavailable: boolean;
  readonly sessionHostId: string;
  /**
   * The chat migration's current result on the open task's status lane;
   * `null` for a task that is not open, whose chats with no stated kind are
   * then not known to be open.
   */
  readonly migrationResult: ChatMigrationResult | null;
}

/**
 * The Bots tab's row line for a bot the card shows as not `full`, or `null`
 * for its state word: a `full` bot, and an `unknown` one while the task has
 * no update result to say so.
 */
function cardReasonLine(
  powers: ChatPowers,
  result: ChatMigrationResult | null,
  ordinaryTeamChat: boolean,
): string | null {
  if (powers === "full" || omitsTeamMigrationLine(powers, ordinaryTeamChat))
    return null;
  if (powers === "unknown" && result === null) return null;
  return CHAT_POWERS_ROW_LINE[powers];
}

/** The card, under the notification indicators of the task's chats, which its bots' states read. */
/**
 * What a person may do with the task's chat `row`, as its message box would
 * say: a thread is started only under a bot that is `full`, whose computer
 * refuses one anyway, and one that is not says why as the Bots tab does.
 */
function rowChatPowers(
  row: TaskChatRow,
  laneHostId: string,
  result: ChatMigrationResult | null,
): ChatPowers {
  const lane = laneHostId.length === 0 ? null : laneHostId;
  return chatPowers(
    {
      chatId: row.id,
      hostId: row.hostId,
      record: {
        chatId: row.id,
        ownerUserId: row.userId,
        chatKind: row.chatKind,
        threadOf: row.threadOf,
      },
    },
    { laneHostId: lane, result },
    readChatPowersFacts(row.id, row.hostId, lane),
  );
}

function TaskCardView(props: TaskCardViewProps): ReactNode {
  return (
    <TaskChatIndicatorScope epicId={props.task.id} chats={props.chats}>
      <TaskCardViewBody {...props} />
    </TaskChatIndicatorScope>
  );
}

/** The bots the card lists: all of them, or the most urgent up to its limit. */
function cardBotsShown(
  bots: ReadonlyArray<TaskBotSummary>,
): ReadonlyArray<TaskBotSummary> {
  if (bots.length <= CARD_BOT_LIMIT) return bots;
  return [...bots]
    .sort((left, right) => urgencyRank(left.state) - urgencyRank(right.state))
    .slice(0, CARD_BOT_LIMIT);
}

function TaskCardViewBody(props: TaskCardViewProps): ReactNode {
  const { task } = props;
  const activity = useEpicAgentActivity(task.id);
  const needsYouPrompts = useNeedsYouPrompts(task.id);
  const failures = useTaskChatFailures(task.id, props.chats);
  const unreadReplies = useTaskChatUnreadReplies(task.id, props.chats);
  const byChatId = useThreadReadStore((state) => state.byChatId);
  const viewerId = useThreadReadStore((state) => state.viewerId);
  const readState = { byChatId };
  const now = useSampledNow();
  const bots = useMemo(
    () =>
      summarizeTaskBots({
        chats: props.chats,
        census: props.census,
        activity,
        needsYou: needsYouByChat(needsYouPrompts, task.id),
        failures,
      }),
    [activity, needsYouPrompts, props.census, props.chats, failures, task.id],
  );
  useMeetThreads(bots);
  const shown = cardBotsShown(bots);
  const more = bots.length - shown.length;
  const unread = threadsOf(bots).filter(
    (thread) =>
      startedByViewer(thread.chat, viewerId) &&
      thread.chat.hostId !== null &&
      unreadReplies.get(chatFailureKey(thread.chat.hostId, thread.chat.id)) ===
        true,
  ).length;
  const addBot = useAddBotAction(task.id);
  const assistantTask = useIsAssistantTask(task.id);
  const drawerUnavailable = useTaskDrawerUnavailable(task.id, task.tabId);
  const botsReachable = useTaskPanelViewReachable("bots") && !drawerUnavailable;
  const openPanel = (): void => {
    task.onOpen();
    showTaskPanel(task.id, "bots", null);
  };
  // The threads the card counts are the person's own, which Bots lists under
  // either filter, once no search stands in for its list.
  const openThreads = (): void => {
    task.onOpen();
    showTaskPanelThreads(task.id);
  };
  return (
    <div className="flex flex-col py-1.5" data-testid="task-hover-card">
      <div className="flex min-w-0 items-center gap-1 ps-3 pe-1.5 pb-1">
        {task.factoryBadge === null ? null : (
          <FactoryBadge color={task.factoryBadge.color} className={undefined} />
        )}
        <span className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground">
          {displayTitle(task.title, "epic")}
        </span>
        {addBot === null ? null : (
          <PanelIconButton
            label="Add a bot"
            onClick={() => {
              addBot(task.id);
            }}
          >
            <Plus />
          </PanelIconButton>
        )}
        {botsReachable ? (
          <PanelIconButton label="Open the full panel" onClick={openPanel}>
            <Maximize2 />
          </PanelIconButton>
        ) : null}
        <CardCloseButton task={task} />
      </div>
      <CardEnvironmentAndLabels
        taskId={task.id}
        environmentName={task.environmentName}
      />
      {task.counts}
      {bots.length === 0 ? (
        <CardNoBots loading={props.loading} unavailable={props.unavailable} />
      ) : null}
      {shown.map((bot) => {
        const powers = rowChatPowers(
          bot.chat,
          props.sessionHostId,
          props.migrationResult,
        );
        return (
          <CardBotRow
            key={bot.chat.id}
            taskId={task.id}
            bot={bot}
            startsThreads={
              !assistantTask &&
              botStartsThreads(bot.chat.hostId, props.sessionHostId) &&
              powers === "full" &&
              bot.ordinaryTeamChat !== true
            }
            reason={cardReasonLine(
              powers,
              props.migrationResult,
              bot.ordinaryTeamChat === true,
            )}
            activity={botCardActivityParts(bot.state, bot.chat, readState, now)}
            // An action on a task that is not open waits for the task to open
            // and the bot's row to arrive, then runs on the session's own view
            // of the bot, with the bot's own computer.
            onOpen={() => {
              openBotWhenReady(task, bot.chat);
            }}
            onStartThread={() => {
              startThreadWhenReady(task, bot.chat);
            }}
          />
        );
      })}
      {more > 0 && botsReachable ? (
        <CardLinkRow
          icon={
            <MoreHorizontal
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden
            />
          }
          label={`${String(more)} more ${more === 1 ? "bot" : "bots"}`}
          value={null}
          onClick={openPanel}
        />
      ) : null}
      {/* A thread waiting on the person already reads Needs you on its bot's row. */}
      {unread > 0 && botsReachable && !assistantTask ? (
        <CardLinkRow
          icon={
            <ThreadGlyph
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden
            />
          }
          label="Threads"
          value={`${String(unread)} unread`}
          onClick={openThreads}
        />
      ) : null}
      <TaskCardStatus epicId={task.id} tabId={task.tabId} />
    </div>
  );
}

/**
 * Under the task's name: the environment it is in, then its labels as chips,
 * each only when there is something to show. The chips are the labels the
 * row's colour bar draws, in the same order (`drawnTaskLabels`).
 */
function CardEnvironmentAndLabels(props: {
  readonly taskId: string;
  readonly environmentName: string | null;
}): ReactNode {
  const taskLabels = useTaskOrganization(props.taskId, undefined)?.labels;
  // The row's colour bar draws these same labels, in this order.
  const labels = useMemo(() => drawnTaskLabels(taskLabels ?? []), [taskLabels]);
  return (
    <>
      {props.environmentName === null ? null : (
        <div
          data-testid="task-hover-card-environment"
          className="flex min-w-0 items-center gap-1.5 ps-3 pe-3 pb-1 text-ui-xs text-muted-foreground"
        >
          <Layers aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{props.environmentName}</span>
        </div>
      )}
      {labels.length === 0 ? null : (
        <div
          data-testid="task-hover-card-labels"
          className="flex min-w-0 flex-wrap gap-1 ps-3 pe-3 pb-1.5"
        >
          {labels.map((label) => (
            <OrganizationLabelChip
              key={`${label.ownerId}:${label.labelId}`}
              label={label}
            />
          ))}
        </div>
      )}
    </>
  );
}

/** What the card shows in place of its bot rows while it has none. */
function CardNoBots(props: {
  readonly loading: boolean;
  readonly unavailable: boolean;
}): ReactNode {
  return (
    <>
      {props.loading ? <CardBotRowSkeletons /> : null}
      {props.unavailable ? (
        <p className="px-3 py-1.5 text-ui-xs text-muted-foreground">
          Unavailable right now
        </p>
      ) : null}
      {!props.loading && !props.unavailable ? (
        <p className="px-3 py-1.5 text-ui-xs text-muted-foreground">
          No bots in this task yet.
        </p>
      ) : null}
    </>
  );
}

/**
 * The task's close, in the phone's drawer only: the row there draws none, and
 * elsewhere the row's own close is beside it.
 */
function CardCloseButton(props: { readonly task: TaskCardTask }): ReactNode {
  const { task } = props;
  const inDrawer = useTaskListInDrawer();
  if (!inDrawer || task.close === null || task.close.disabled) return null;
  const close = task.close;
  return (
    <PanelIconButton
      label={
        task.factoryBadge === null ? "Close this task" : "Close this factory"
      }
      onClick={close.onClose}
    >
      <X />
    </PanelIconButton>
  );
}

function CardBotRow(props: {
  readonly taskId: string;
  readonly bot: TaskBotSummary;
  readonly startsThreads: boolean;
  /** Why the bot is read-only or set aside, shown in place of `word`. */
  readonly reason: string | null;
  readonly activity: BotActivityParts;
  readonly onOpen: () => void;
  readonly onStartThread: () => void;
}): ReactNode {
  const { bot } = props;
  const pausedService = usePausedService(props.taskId, bot.chat.id);
  const move = useChatRowMove(props.taskId, bot.chat.id);
  const reason = move ? null : props.reason;
  // With no hover in the phone's drawer, the + is always drawn.
  const inDrawer = useTaskListInDrawer();
  return (
    <div className="group/card-bot relative flex min-w-0 items-center">
      <button
        type="button"
        data-testid="task-hover-card-bot"
        className={cn(
          "flex min-h-9.5 w-full min-w-0 items-center gap-2 px-3 text-start outline-none group-hover/card-bot:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50",
          // The + takes room at the end, so the state stays in sight beside it.
          props.startsThreads &&
            (inDrawer
              ? "pe-9.5"
              : "group-focus-within/card-bot:pe-9.5 group-hover/card-bot:pe-9.5"),
        )}
        onClick={props.onOpen}
      >
        <BotMascot
          chatId={bot.chat.id}
          appearance={bot.chat.appearance ?? null}
          taskId={props.taskId}
          size="xs"
        />
        {reason === null ? (
          <BotNameBesideMarks
            title={displayTitle(bot.chat.title, "bot")}
            className="text-ui-sm text-foreground"
          />
        ) : (
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className="min-w-0 truncate text-ui-sm text-foreground">
              {displayTitle(bot.chat.title, "bot")}
            </span>
          </span>
        )}
        {reason !== null ? (
          <span className="flex min-w-0 shrink items-center gap-1.5 text-ui-xs text-muted-foreground">
            <Lock className="size-3 shrink-0" aria-hidden />
            <span className="truncate">{reason}</span>
          </span>
        ) : (
          <BotStateMarks
            state={move?.state ?? bot.state}
            activity={move?.activity ?? props.activity}
            pausedService={pausedService}
            className="flex-1 justify-end"
          />
        )}
      </button>
      {props.startsThreads ? (
        <span
          className={cn(
            "absolute end-2",
            inDrawer
              ? "flex"
              : "hidden group-focus-within/card-bot:flex group-hover/card-bot:flex",
          )}
        >
          <PanelIconButton label="New thread" onClick={props.onStartThread}>
            <Plus />
          </PanelIconButton>
        </span>
      ) : null}
    </div>
  );
}

/**
 * Two bot rows' outlines while the bots load, so the card keeps the shape it
 * will have rather than reading as a task with nothing in it.
 */
function CardBotRowSkeletons(): ReactNode {
  return (
    <div aria-hidden data-testid="task-hover-card-loading">
      {[0, 1].map((index) => (
        <div key={index} className="flex min-h-9.5 items-center gap-2 px-3">
          <Skeleton className="size-4 shrink-0 rounded-full" />
          <Skeleton className="h-3 w-2/3" />
          <Skeleton className="ms-auto h-3 w-1/6" />
        </div>
      ))}
    </div>
  );
}

/** A row under the bots that leads into the panel, sized as a bot row. */
function CardLinkRow(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly value: string | null;
  readonly onClick: () => void;
}): ReactNode {
  return (
    <button
      type="button"
      className="flex min-h-9.5 min-w-0 items-center gap-2 px-3 text-start text-ui-sm text-foreground outline-none hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50"
      onClick={props.onClick}
    >
      {props.icon}
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
      {props.value === null ? null : (
        <span className="shrink-0 text-ui-xs font-semibold text-foreground">
          {props.value}
        </span>
      )}
      <ChevronRight
        className="size-3 shrink-0 text-muted-foreground"
        aria-hidden
      />
    </button>
  );
}

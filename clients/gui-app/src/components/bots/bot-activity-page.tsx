import { replaceEqualDeep } from "@tanstack/react-query";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import {
  useIndicatorsVisible,
  useVisibleIndicatorStore,
} from "@/components/notifications/indicator-visibility-context";
import { useStore } from "zustand";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import type { TaskContextResult } from "@traycer/protocol/host/epic/unary-schemas";
import type { BotThreadSummary } from "@traycer/protocol/host/bot/conversation-schemas";
import type { BotSessionOpen } from "@/stores/bots/bot-open-thread-store";
import type {
  BotInputNeeded,
  BotNotificationSubscription,
  BotTaskEntry,
} from "@traycer/protocol/host/bot/schemas";
import { Badge } from "@/components/ui/badge";
import { NestedChatStatusGlyph } from "@/components/epic-canvas/sidebar/epic-sidebar-chat-tree";
import { revealArchiveHiddenIds } from "@/components/epic-canvas/sidebar/epic-sidebar-selection";
import {
  chatDescendantKind,
  chatDescendantStatusRollup,
  chatStatusRollupWords,
  ownChatStatusKind,
  type ChatDescendantStatusKind,
  type ChatDescendantStatusRollup,
} from "@/components/epic-canvas/sidebar/use-chat-archive-hidden-ids";
import { useChatRowOpenRef } from "@/components/epic-canvas/sidebar/use-chat-row-open-ref";
import { usePaneFocusProbe } from "@/components/epic-tabs/pane-visibility-context";
import { BotActivityDetails } from "@/components/bots/bot-activity-details";
import { BotTaskControls } from "@/components/bots/bot-task-actions";
import { TaskFocusBoundary } from "@/components/bots/task-focus-boundary";
import { ChannelPost } from "@/components/bots/bot-channel-post";
import { ChatIndicatorHostScopes } from "@/components/notifications/chat-indicator-host-scopes";
import {
  ChatIndicatorAttestedContext,
  ChatIndicatorFreshHostsContext,
} from "@/components/notifications/chat-indicator-fresh-hosts-context";
import type { BotActiveTasks } from "@/hooks/bots/use-bot-active-tasks";
import {
  useBotTaskAgents,
  type BotTaskAgentNode,
  type BotTaskAgents,
} from "@/hooks/bots/use-bot-task-agents";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { useEpicGetTaskContexts } from "@/hooks/epic/use-epic-get-task-contexts-query";
import {
  agentActivityTiers,
  type AgentActivityTier,
} from "@/lib/agent-activity";
import type { BotActiveTask } from "@/lib/bots/bot-activity-model";
import {
  botActivityMemberName,
  type BotMemberResolver,
} from "@/lib/bots/bot-member-names";
import { describeTaskInterval, firstLineOf } from "@/lib/bots/bot-trunk-model";
import { postTextOf } from "@/lib/bots/reply-row";
import { displayTitle } from "@/lib/display-title";
import { BOT_SEARCH_PAGE_SIZE } from "@/lib/bots/bot-search-model";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import {
  chatIndicatorHostScopes,
  EMPTY_CHAT_INDICATOR_SCOPES,
} from "@/lib/notifications/chat-indicator-scopes";
import { useRegisteredEpicLiveAgents } from "@/lib/epic-selectors";
import {
  formatAbsoluteDateTime,
  useRelativeTimestamp,
} from "@/lib/relative-time";
import {
  activateTabIntent,
  navigateToTabIntent,
  resourceEpicTabIntent,
} from "@/lib/tab-navigation";
import { openEpicFromListIntent } from "@/lib/tab-navigation/intents";
import { cn } from "@/lib/utils";
import {
  useAgentActivityCoverage,
  useAttestedEpicAgentActivity,
} from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { useShallow } from "zustand/react/shallow";
import { appLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  EMPTY_NOTIFICATION_INDICATOR_STATE,
  notificationIndicatorStateOf,
  selectUnreadLocalFailures,
  type NotificationIndicatorState,
  type UnreadLocalFailures,
} from "@/stores/notifications/notification-indicator-state";

function reportingFocusSurface(target: HTMLElement): "menu" | "dialog" | null {
  if (target.closest('[role="menu"]')) return "menu";
  if (target.closest('[role="dialog"]')) return "dialog";
  return null;
}

function taskRowFor(
  activity: HTMLElement,
  taskId: string,
): HTMLElement | undefined {
  return Array.from(
    activity.querySelectorAll<HTMLElement>("[data-task-id]"),
  ).find((element) => element.dataset.taskId === taskId);
}

const NO_WAITING: ReadonlyArray<BotInputNeeded> = [];
const NO_FOCUS = {
  focusedAt: undefined,
  focusArtifactId: undefined,
  focusThreadId: undefined,
  migrationSource: undefined,
};

/**
 * A bot's Activity page (Tracy Bots, decision 182): one list of the tasks
 * the bot started, across its trunk and every thread: active tasks first,
 * then recently ended tracking. A row is drawn as the Chats
 * panel draws a parent: its status rolled up from the task's agents, its
 * title and badges, what it is doing in words, and, where this window holds
 * the task's session, its agents folded under a chevron.
 */
export function BotActivityPage(props: {
  readonly botId: string;
  readonly hostId: string;
  /** Whether the tab's host is the one running the bot. */
  readonly boundHere: boolean;
  readonly active: BotActiveTasks;
  readonly roomFresh: boolean;
  readonly notificationSubscriptions: ReadonlyArray<BotNotificationSubscription> | null;
  readonly trunkChatId: string;
  readonly onOpenSession: BotSessionOpen;
  /** Names the members who paused or ran something. */
  readonly resolveMember: BotMemberResolver;
  /** The bot's threads, as listed; `null` while the list is not read. */
  readonly threads: ReadonlyArray<BotThreadSummary> | null;
}): ReactNode {
  const { botId, hostId, boundHere, active, resolveMember } = props;
  const activityRef = useRef<HTMLElement>(null);
  const lastTaskFocus = useRef<{
    taskId: string;
    target: HTMLElement;
    reportingSurface: "menu" | "dialog" | null;
    reportingTrigger: HTMLButtonElement | null;
  } | null>(null);
  const rememberTaskFocus = useCallback(
    (taskId: string, target: EventTarget): void => {
      if (target instanceof HTMLElement) {
        const activity = activityRef.current;
        const reportingSurface = reportingFocusSurface(target);
        const row =
          activity === null ? undefined : taskRowFor(activity, taskId);
        lastTaskFocus.current = {
          taskId,
          target,
          reportingSurface,
          reportingTrigger:
            reportingSurface === null
              ? null
              : (row?.querySelector<HTMLButtonElement>(
                  '[aria-label="Reporting actions"]',
                ) ?? null),
        };
      }
    },
    [],
  );
  useEffect(() => {
    const clearFocusOwner = (): void => {
      lastTaskFocus.current = null;
    };
    document.addEventListener("focusin", clearFocusOwner, true);
    return () => document.removeEventListener("focusin", clearFocusOwner, true);
  }, []);
  const captureTaskFocus = useCallback((): void => {
    const owner = lastTaskFocus.current;
    if (
      owner !== null &&
      owner.target.isConnected &&
      document.activeElement !== owner.target
    )
      lastTaskFocus.current = null;
  }, []);
  const isPaneFocused = usePaneFocusProbe();
  const restoreTaskFocus = useCallback((): void => {
    const previous = lastTaskFocus.current;
    const activity = activityRef.current;
    if (previous === null || activity === null || previous.target.isConnected)
      return;
    if (document.activeElement !== document.body) return;
    if (!isPaneFocused()) {
      lastTaskFocus.current = null;
      return;
    }
    const row = taskRowFor(activity, previous.taskId);
    const reportingTrigger =
      previous.reportingSurface !== null
        ? row?.querySelector<HTMLButtonElement>(
            '[aria-label="Reporting actions"]',
          )
        : null;
    if (
      previous.reportingSurface === "menu" &&
      reportingTrigger &&
      reportingTrigger === previous.reportingTrigger
    )
      return;
    const target =
      reportingTrigger ??
      row?.querySelector<HTMLButtonElement>(
        '[data-testid="bot-activity-task-open"]',
      ) ??
      activity;
    lastTaskFocus.current = null;
    target.focus();
  }, [isPaneFocused]);
  useLayoutEffect(() => {
    restoreTaskFocus();
  });
  const viewer = useAuthStore((s) => s.profile);
  const nameOf = useCallback(
    (memberId: string): string =>
      botActivityMemberName(memberId, viewer, resolveMember),
    [resolveMember, viewer],
  );
  const [pageSize, setPageSize] = useState(BOT_SEARCH_PAGE_SIZE);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const recentRows = active.recentRows;
  const indicatorOf = active.indicatorOf;
  const visibleRecent = useMemo(
    () =>
      recentRows.filter((entry, index) => {
        const indicator = indicatorOf(entry.task.taskId);
        return (
          index < pageSize ||
          expandedIds.has(entry.task.taskId) ||
          (entry.task.inputNeeded?.length ?? 0) > 0 ||
          indicator.pendingApproval ||
          indicator.pendingInterview ||
          indicator.pendingFork ||
          indicator.unreadFailure
        );
      }),
    [recentRows, indicatorOf, pageSize, expandedIds],
  );
  const visibleRows = useMemo(
    () => [...active.rows, ...visibleRecent],
    [active.rows, visibleRecent],
  );
  const taskIds = useMemo(
    () => visibleRows.map((row) => row.task.taskId),
    [visibleRows],
  );
  const contexts = useEpicGetTaskContexts(taskIds, viewer?.userId ?? null, {
    enabled: taskIds.length > 0,
  });
  const heading = "Tasks";
  return (
    <section
      ref={activityRef}
      tabIndex={-1}
      aria-label={heading}
      className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-4"
      data-testid="bot-activity-page"
    >
      {visibleRows.length === 0 && !props.roomFresh ? (
        <p className="py-1 text-ui-xs text-muted-foreground">Status unknown</p>
      ) : null}
      {visibleRows.length === 0 &&
      props.roomFresh &&
      props.notificationSubscriptions?.length === 0 ? (
        <ActivityEmptyState />
      ) : null}
      {visibleRows.length > 0 ? (
        <ul className="flex flex-col gap-0.5">
          {active.rows.length > 0 ? (
            <li key="heading-active">
              <h3 className="text-ui-xs tracking-[0.08em] text-muted-foreground uppercase">
                {heading}
              </h3>
            </li>
          ) : null}
          {visibleRows.map((entry, index) => (
            <li key={entry.task.taskId}>
              {index === active.rows.length ? (
                <h3 className="text-ui-xs tracking-[0.08em] text-muted-foreground uppercase">
                  Recently finished
                </h3>
              ) : null}
              <ActiveTaskRow
                botId={botId}
                hostId={hostId}
                boundHere={boundHere}
                nameOf={nameOf}
                entry={entry}
                onTaskFocus={rememberTaskFocus}
                onBeforeTaskChange={captureTaskFocus}
                onReportingRemoved={restoreTaskFocus}
                indicator={active.indicatorOf(entry.task.taskId)}
                title={
                  contexts.tasksById.get(entry.task.taskId)?.epic?.light
                    ?.title ?? null
                }
                titleState={taskTitleState(
                  contexts.resolutionsById.get(entry.task.taskId),
                  contexts.pendingTaskIds.has(entry.task.taskId),
                )}
                threads={props.threads}
                expanded={expandedIds.has(entry.task.taskId)}
                onExpandedChange={(open) =>
                  setExpandedIds((prior) => {
                    const next = new Set(prior);
                    if (open) next.add(entry.task.taskId);
                    else next.delete(entry.task.taskId);
                    return next;
                  })
                }
              />
            </li>
          ))}
        </ul>
      ) : null}
      {visibleRecent.length < recentRows.length ? (
        <button
          type="button"
          onClick={() => setPageSize((size) => size + BOT_SEARCH_PAGE_SIZE)}
          className="self-start text-ui-sm text-muted-foreground underline"
        >
          Show older
        </button>
      ) : null}
      <BotActivityDetails
        roomFresh={props.roomFresh}
        trunkChatId={props.trunkChatId}
        threads={props.threads}
        onOpenSession={props.onOpenSession}
        subscriptions={
          !props.roomFresh && props.notificationSubscriptions?.length === 0
            ? null
            : props.notificationSubscriptions
        }
      />
    </section>
  );
}

function ActivityEmptyState(): ReactNode {
  return (
    <div
      data-testid="bot-activity-empty"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-6 py-8 text-center"
    >
      <svg
        data-testid="bot-activity-empty-art"
        aria-hidden="true"
        className="size-24 text-muted-foreground"
        viewBox="0 0 116 98"
        fill="none"
      >
        <rect
          x="15"
          y="18"
          width="78"
          height="53"
          rx="8"
          stroke="currentColor"
          strokeOpacity=".22"
          strokeWidth="1.5"
        />
        <rect
          x="23"
          y="25"
          width="78"
          height="53"
          rx="8"
          fill="var(--background)"
          stroke="currentColor"
          strokeOpacity=".55"
          strokeWidth="1.5"
        />
        <circle cx="39" cy="43" r="5" stroke="currentColor" strokeWidth="1.5" />
        <path
          d="M49 41h31M49 47h21M34 60h5M46 60h34"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeOpacity=".7"
        />
        <circle
          cx="87"
          cy="70"
          r="12"
          fill="var(--background)"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        <path
          d="m82 70 3 3 6-6"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <div className="space-y-1">
        <p className="text-ui-sm font-medium">No activity yet</p>
        <p className="max-w-sm text-ui-sm text-muted-foreground">
          Keep track of work Tracy is handling. Tasks and updates that need your
          attention will appear here.
        </p>
      </div>
    </div>
  );
}

type TaskTitleState = "loading" | "denied" | "absent" | "unknown";

function activityTaskTitle(
  title: string | null,
  state: TaskTitleState,
): string {
  if (title !== null) return displayTitle(title, "epic");
  if (state === "loading") return "Loading task title…";
  if (state === "denied" || state === "absent") return "Task unavailable";
  return "Task";
}

function taskTitleState(
  result: TaskContextResult | undefined,
  pending: boolean,
): TaskTitleState {
  if (result?.status === "confirmed-absent") return "absent";
  if (result?.status === "unknown" && result.reason === "denied")
    return "denied";
  return pending ? "loading" : "unknown";
}

/** One agent the row's glyph rolls up, with what it holds unread or pending. */
type TaskAgentState = {
  readonly id: string;
  readonly indicator: NotificationIndicatorState;
  readonly fresh: boolean;
};

/**
 * The row's glyph: the task's agents on the Chats panel's ladder, through
 * the panel's own fold. The agents are the ones this window's session for the
 * task names, and, session or not, the ones the activity plane reports
 * working and the ones a surface waits on. What the task holds unread that
 * no such agent accounts for is one more done or failure.
 */
function taskRollup(input: {
  readonly agents: ReadonlyArray<TaskAgentState>;
  readonly tiers: ReadonlyMap<string, AgentActivityTier>;
  readonly inputNeeded: ReadonlyArray<BotInputNeeded>;
  readonly aggregate: NotificationIndicatorState;
}): ChatDescendantStatusRollup | null {
  const states = new Map(
    input.agents.map((agent) => [agent.id, agent.indicator]),
  );
  for (const id of input.tiers.keys()) {
    if (!states.has(id)) states.set(id, EMPTY_NOTIFICATION_INDICATOR_STATE);
  }
  for (const waiting of input.inputNeeded) {
    if (!states.has(waiting.agentChatId)) {
      states.set(waiting.agentChatId, EMPTY_NOTIFICATION_INDICATOR_STATE);
    }
  }
  const kinds: Array<ChatDescendantStatusKind | null> = [];
  for (const [id, state] of states) {
    kinds.push(
      chatDescendantKind(
        withSurfaces(state, input.inputNeeded, id),
        input.tiers.get(id),
      ),
    );
  }
  const known = [...states.entries()].map(([id, state]) =>
    withSurfaces(state, input.inputNeeded, id),
  );
  if (
    input.aggregate.pendingApproval &&
    !known.some((state) => state.pendingApproval)
  ) {
    kinds.push("approval");
  }
  if (
    input.aggregate.pendingInterview &&
    !known.some((state) => state.pendingInterview)
  ) {
    kinds.push("interview");
  }
  if (
    input.aggregate.pendingFork &&
    !known.some((state) => state.pendingFork)
  ) {
    kinds.push("fork");
  }
  if (
    input.aggregate.unreadFailure &&
    !known.some((state) => state.unreadFailure)
  ) {
    kinds.push("failure");
  }
  if (input.aggregate.unreadDone && !known.some((state) => state.unreadDone)) {
    kinds.push("done");
  }
  return chatDescendantStatusRollup(kinds);
}

/** An agent's state with the surfaces that wait on a person for it. */
function withSurfaces(
  state: NotificationIndicatorState,
  inputNeeded: ReadonlyArray<BotInputNeeded>,
  chatId: string,
): NotificationIndicatorState {
  const asked = inputNeeded.filter((waiting) => waiting.agentChatId === chatId);
  if (asked.length === 0) return state;
  return {
    ...state,
    pendingApproval:
      state.pendingApproval ||
      asked.some((waiting) => waiting.surface.kind === "approval"),
    pendingInterview:
      state.pendingInterview ||
      asked.some((waiting) => waiting.surface.kind !== "approval"),
  };
}

type ActiveTaskRowProps = {
  readonly botId: string;
  readonly hostId: string;
  readonly boundHere: boolean;
  readonly nameOf: (userId: string) => string;
  readonly entry: BotActiveTask;
  readonly onTaskFocus: (taskId: string, target: EventTarget) => void;
  readonly onBeforeTaskChange: () => void;
  readonly onReportingRemoved: () => void;
  /** What the task's agents hold unread, together. */
  readonly indicator: NotificationIndicatorState;
  readonly title: string | null;
  readonly titleState: TaskTitleState;
  readonly threads: ReadonlyArray<BotThreadSummary> | null;
  readonly expanded: boolean;
  readonly onExpandedChange: (open: boolean) => void;
};

const NO_CHAT_EPIC_IDS: Readonly<Record<string, string>> = {};
const NO_LOCAL_FAILURES: ReadonlyArray<UnreadLocalFailures> = [];
const NO_TASK_AGENT_STATES: ReadonlyArray<TaskAgentState> = [];

/**
 * A task's row under its agents' indicators, each asked of the host that owns
 * the agent, as the Chats panel asks: one host answers only for its own
 * agents, and a task's agents can run on several.
 */
function ActiveTaskRow(props: ActiveTaskRowProps): ReactNode {
  const taskId = props.entry.task.taskId;
  const agents = useBotTaskAgents(taskId);
  const indicatorsVisible = useIndicatorsVisible();
  const scopes = useMemo(
    () =>
      indicatorsVisible
        ? chatIndicatorHostScopes(
            (agents?.nodes ?? []).map((node) => ({
              chatId: node.id,
              hostId: agentHostOf(node, agents),
            })),
          )
        : EMPTY_CHAT_INDICATOR_SCOPES,
    [agents, indicatorsVisible],
  );
  const chatEpicIds = useMemo(
    () =>
      indicatorsVisible
        ? Object.fromEntries(
            (agents?.nodes ?? []).map((node) => [node.id, taskId]),
          )
        : NO_CHAT_EPIC_IDS,
    [agents, taskId, indicatorsVisible],
  );
  return (
    <TaskFocusBoundary
      beforeChange={props.onBeforeTaskChange}
      afterChange={props.onReportingRemoved}
    >
      <ChatIndicatorHostScopes
        freshnessMode="activity"
        scopes={scopes}
        chatEpicIds={chatEpicIds}
      >
        <TaskFocusBoundary
          beforeChange={props.onBeforeTaskChange}
          afterChange={props.onReportingRemoved}
        >
          <ActiveTaskRowBody {...props} agents={agents} />
        </TaskFocusBoundary>
      </ChatIndicatorHostScopes>
    </TaskFocusBoundary>
  );
}

/** The host owning an agent, else the one serving the task's session. */
function agentHostOf(
  node: BotTaskAgentNode,
  agents: BotTaskAgents | null,
): string {
  return node.ownerHostId ?? agents?.sessionHostId ?? UNKNOWN_HOST_PLACEHOLDER;
}

function ActiveTaskRowBody(
  props: ActiveTaskRowProps & { readonly agents: BotTaskAgents | null },
): ReactNode {
  const { botId, hostId, boundHere, nameOf, entry, indicator, agents } = props;
  const { task } = entry;
  const taskId = task.taskId;
  const inputNeeded = task.inputNeeded ?? NO_WAITING;
  const activity = useAttestedEpicAgentActivity(taskId);
  const tiers = agentActivityTiers(activity);
  const agentStates = useTaskAgentStates(taskId, agents);
  const rollup = useMemo(
    () =>
      taskRollup({
        agents: agentStates,
        tiers,
        inputNeeded,
        aggregate: indicator,
      }),
    [agentStates, indicator, inputNeeded, tiers],
  );
  const { expanded, onExpandedChange } = props;
  const navigate = useNavigate();
  const openTask = (): void =>
    navigateToTabIntent(
      navigate,
      openEpicFromListIntent({
        epicId: taskId,
        focus: undefined,
        name: props.title ?? undefined,
        replaceEmptyDraftId: null,
      }),
      undefined,
    );
  return (
    <div
      data-testid={
        task.state === "ended" ? "bot-activity-ended-task" : "bot-activity-task"
      }
      data-task-id={taskId}
      onFocusCapture={(event) => props.onTaskFocus(taskId, event.target)}
      data-band={entry.band}
      className="flex flex-col gap-0.5"
    >
      <div className="flex min-w-0 items-start gap-1">
        {agents === null ? (
          <span aria-hidden className="size-6 shrink-0" />
        ) : (
          <button
            type="button"
            aria-label={expanded ? "Hide agents" : "Show agents"}
            aria-expanded={expanded}
            data-testid="bot-activity-task-chevron"
            onClick={() => onExpandedChange(!expanded)}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/6 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ChevronRight
              aria-hidden
              className={cn(
                "size-3.5 transition-transform",
                expanded && "rotate-90",
              )}
            />
          </button>
        )}
        <button
          type="button"
          data-testid="bot-activity-task-open"
          onClick={openTask}
          className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-sm px-1 py-1 text-left hover:bg-foreground/6 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <TaskRowSummary
            botId={botId}
            hostId={hostId}
            entry={entry}
            title={props.title}
            titleState={props.titleState}
            rollup={rollup}
            agentsReadable={agents !== null}
            threads={props.threads}
          />
        </button>
        <BotTaskControls
          botId={botId}
          hostId={hostId}
          task={task}
          boundHere={boundHere}
          nameOf={nameOf}
          onBeforeTaskChange={props.onBeforeTaskChange}
          onReportingRemoved={props.onReportingRemoved}
        />
      </div>
      <TaskFocusBoundary
        beforeChange={props.onBeforeTaskChange}
        afterChange={props.onReportingRemoved}
      >
        {expanded && agents !== null ? (
          <TaskAgentRows
            taskId={taskId}
            agents={agents}
            agentStates={agentStates}
            tiers={tiers}
            inputNeeded={inputNeeded}
            waitingFresh={task.inputNeeded !== null}
          />
        ) : null}
      </TaskFocusBoundary>
    </div>
  );
}

/**
 * What each agent this window's session names for the task holds unread or
 * pending, as its owning host answers (the row's `ChatIndicatorHostScopes`);
 * none for a cold task.
 */
function useTaskAgentStates(
  taskId: string,
  agents: BotTaskAgents | null,
): ReadonlyArray<TaskAgentState> {
  const chatIndicators = useContext(ChatIndicatorAttestedContext);
  const freshHosts = useContext(ChatIndicatorFreshHostsContext);
  // The agents' unread app-local failures alone, not every app-local row.
  const visible = useIndicatorsVisible();
  const localStore = useVisibleIndicatorStore(
    appLocalNotificationsStore,
    visible,
  );
  const localFailures = useStore(
    localStore,
    useShallow((state): ReadonlyArray<UnreadLocalFailures> =>
      visible
        ? (agents?.nodes ?? []).map((node) =>
            selectUnreadLocalFailures(
              state,
              { epicId: taskId, chatId: node.id },
              agentHostOf(node, agents),
            ),
          )
        : NO_LOCAL_FAILURES,
    ),
  );
  const projected = useMemo(
    () =>
      visible
        ? (agents?.nodes ?? []).map((node, index) => ({
            id: node.id,
            fresh: freshHosts[agentHostOf(node, agents)],
            indicator: notificationIndicatorStateOf(
              localFailures[index],
              { epicId: taskId, chatId: node.id },
              agentHostOf(node, agents),
              chatIndicators,
            ),
          }))
        : NO_TASK_AGENT_STATES,
    [agents, chatIndicators, freshHosts, localFailures, taskId, visible],
  );
  const stableProjected = useStableValue(
    projected,
    (left, right) => replaceEqualDeep(left, right) === left,
  );
  const [lastVisible, setLastVisible] = useState(stableProjected);
  if (visible && lastVisible !== stableProjected)
    setLastVisible(stableProjected);
  return visible ? stableProjected : lastVisible;
}

/**
 * The row as the Chats panel draws a parent: the rolled-up glyph, named by
 * its per-tier counts as the panel's collapsed parent is, the task's title
 * and badges, what the bot named it, and the second line: the winning
 * state in words, a periodic task's next check-in, whether its agents' host
 * is offline, and the thread that started it.
 */
function TaskRowSummary(props: {
  readonly botId: string;
  readonly hostId: string;
  readonly entry: BotActiveTask;
  readonly title: string | null;
  readonly titleState: TaskTitleState;
  readonly rollup: ChatDescendantStatusRollup | null;
  /** Whether this window holds the task's session, which names its agents. */
  readonly agentsReadable: boolean;
  readonly threads: ReadonlyArray<BotThreadSummary> | null;
}): ReactNode {
  const { entry } = props;
  const { task } = entry;
  const rollup =
    task.state === "ended" &&
    (props.rollup?.kind === "running" || props.rollup?.kind === "background")
      ? null
      : props.rollup;
  const inputNeeded = task.inputNeeded ?? NO_WAITING;
  return (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <TaskStatusGlyph rollup={rollup} />
        <span className="min-w-0 flex-1 truncate text-ui-sm text-foreground">
          {activityTaskTitle(props.title, props.titleState)}
        </span>
        {inputNeeded.length === 0 ? null : (
          <Badge
            variant="warning"
            size="xs"
            data-testid="bot-activity-needs-you"
          >
            Needs you
          </Badge>
        )}
      </span>
      {props.title === null && props.titleState === "denied" ? (
        <span className="pl-5.5 text-ui-xs text-muted-foreground">
          The task may no longer be available to you.
        </span>
      ) : null}
      <span
        className="flex min-w-0 flex-wrap gap-x-1.5 pl-5.5 text-ui-xs text-muted-foreground"
        data-testid="bot-activity-task-line"
      >
        <TaskSummaryWords entry={entry} rollup={rollup} />
        <TaskReportingSchedule task={task} />
        {props.agentsReadable || entry.band === "unknown" ? null : (
          <TaskHostOffline
            task={task}
            showUnknown={task.state !== "ended" && rollup === null}
          />
        )}
        <FromThread
          botId={props.botId}
          hostId={props.hostId}
          task={task}
          threads={props.threads}
        />
      </span>
    </>
  );
}

function TaskReportingSchedule(props: {
  readonly task: BotTaskEntry;
}): ReactNode {
  const { task } = props;
  const interval = describeTaskInterval(task);
  if (interval === null) return null;
  return (
    <>
      <span data-testid="bot-activity-every">
        {task.pause === null ? `Reports ${interval}` : "Reports paused"}
      </span>
      {task.pause === null && task.nextAt !== null ? (
        <span className="tabular-nums">
          next check-in {formatAbsoluteDateTime(task.nextAt)}
        </span>
      ) : null}
    </>
  );
}

function TaskStatusGlyph(props: {
  readonly rollup: ChatDescendantStatusRollup | null;
}): ReactNode {
  const { rollup } = props;
  if (rollup === null) {
    return (
      <span
        aria-hidden
        className="size-3.5 shrink-0"
        data-testid="bot-activity-task-glyph"
        data-kind="none"
      />
    );
  }
  return (
    <span
      role="img"
      aria-label={chatStatusRollupWords(rollup)}
      className="inline-flex size-3.5 shrink-0 items-center justify-center"
      data-testid="bot-activity-task-glyph"
      data-kind={rollup.kind}
    >
      <NestedChatStatusGlyph kind={rollup.kind} />
    </span>
  );
}

function TaskSummaryWords(props: {
  readonly entry: BotActiveTask;
  readonly rollup: ChatDescendantStatusRollup | null;
}): ReactNode {
  const { entry, rollup } = props;
  const { task } = entry;
  const inputNeeded = task.inputNeeded ?? NO_WAITING;
  const words = (
    <TaskStateWords
      rollup={rollup}
      entry={entry}
      waiting={newestWaiting(inputNeeded)}
    />
  );
  if (task.state !== "ended") return words;
  let reason = "Tracking ended";
  if (task.endedReason === "completed") reason = "Check-in completed";
  else if (task.endedReason === "by-bot") reason = "Reporting ended";
  const needsAttention =
    inputNeeded.length > 0 ||
    rollup?.kind === "failure" ||
    rollup?.kind === "fork" ||
    rollup?.kind === "approval" ||
    rollup?.kind === "interview";
  return (
    <>
      <span data-testid="bot-activity-ended-reason">{reason}</span>
      {needsAttention ? words : null}
    </>
  );
}

/** The surface most recently reported waiting on a person. */
function newestWaiting(
  inputNeeded: ReadonlyArray<BotInputNeeded>,
): BotInputNeeded | null {
  let newest: BotInputNeeded | null = null;
  for (const waiting of inputNeeded) {
    if (newest === null || waiting.reportedAt > newest.reportedAt) {
      newest = waiting;
    }
  }
  return newest;
}

/** What a surface asks of the person, in a few words. */
function surfaceWords(waiting: BotInputNeeded): string | null {
  const surface = waiting.surface;
  switch (surface.kind) {
    case "approval":
      return `approve ${firstLineOf(surface.summary) ?? surface.tool}`;
    case "question":
      return firstLineOf(surface.questions[0]?.text ?? null);
    case "browser":
      return firstLineOf(surface.reason);
  }
}

function agentsWorking(count: number): string {
  return count === 1 ? "1 agent working" : `${count} agents working`;
}

/**
 * The rollup's winning state in words, with its age where one is known:
 * what waits on the person and since when, how many agents work, or when the
 * task's result came in. Nothing for a periodic task with nothing going on.
 */
function TaskStateWords(props: {
  readonly rollup: ChatDescendantStatusRollup | null;
  readonly entry: BotActiveTask;
  readonly waiting: BotInputNeeded | null;
}): ReactNode {
  const { rollup, entry, waiting } = props;
  if (rollup === null)
    return entry.band === "unknown" ? <span>Status unknown</span> : null;
  const working = Math.max(
    entry.working,
    rollup.runningCount + rollup.backgroundCount,
  );
  switch (rollup.kind) {
    case "failure":
      return <span>needs attention</span>;
    case "fork":
      return <span>waiting on you: a fork to resolve</span>;
    case "approval":
    case "interview": {
      const what = waiting === null ? null : surfaceWords(waiting);
      return (
        <>
          <span className="min-w-0 truncate text-warning-foreground">
            {what === null ? "waiting on you" : `waiting on you: ${what}`}
          </span>
          {waiting === null ? null : <Age at={waiting.reportedAt} />}
        </>
      );
    }
    case "running":
      return <span>{agentsWorking(working)}</span>;
    case "background":
      return <span>{agentsWorking(working)} in the background</span>;
    case "done":
      return (
        <span className="tabular-nums">
          {entry.task.lastCheckinAt === null
            ? "done"
            : `done ${formatAbsoluteDateTime(entry.task.lastCheckinAt)}`}
        </span>
      );
    case "terminal-failure":
      return <span>a terminal failed</span>;
  }
}

function Age(props: { readonly at: number }): ReactNode {
  return <span className="tabular-nums">{useRelativeTimestamp(props.at)}</span>;
}

/**
 * "agents on {host}, offline" for a task whose agents this window cannot
 * read because the host that last reported it is unreachable. If no host has
 * reported the task, show unknown only when no positive status is known.
 */
function TaskHostOffline(props: {
  readonly task: BotTaskEntry;
  readonly showUnknown: boolean;
}): ReactNode {
  const host = reportingHostOf(props.task);
  if (host === null)
    return props.showUnknown ? <span>Status unknown</span> : null;
  return <HostOfflineWords hostId={host.hostId} hostName={host.hostName} />;
}

function HostOfflineWords(props: {
  readonly hostId: string;
  readonly hostName: string;
}): ReactNode {
  const reachability = useHostReachability(props.hostId);
  if (reachability.status !== "unreachable") return null;
  return (
    <span data-testid="bot-activity-task-offline">
      agents on {props.hostName}, offline
    </span>
  );
}

/** The host a surface of the task, else its newest check-in, came from. */
function reportingHostOf(
  task: BotTaskEntry,
): { readonly hostId: string; readonly hostName: string } | null {
  const waiting = newestWaiting(task.inputNeeded ?? []);
  if (waiting !== null) {
    return { hostId: waiting.hostId, hostName: waiting.hostName };
  }
  return null;
}

/**
 * "from thread <its post's first line>" for a task a thread of the bot
 * started; "from a thread" while that post is not read, and nothing for the
 * trunk's own task.
 */
function FromThread(props: {
  readonly botId: string;
  readonly hostId: string;
  readonly task: BotTaskEntry;
  readonly threads: ReadonlyArray<BotThreadSummary> | null;
}): ReactNode {
  const { botId, hostId, task, threads } = props;
  const threadId = task.createdByChatId;
  if (threadId === null) return null;
  const thread =
    threads?.find((listed) => listed.threadId === threadId) ?? null;
  const anchor = thread?.anchor ?? null;
  if (thread === null || anchor === null) {
    return <span data-testid="bot-activity-task-thread">from a thread</span>;
  }
  return (
    <ChannelPost
      botId={botId}
      hostId={hostId}
      conversationId={thread.conversationId}
      messageId={anchor.messageId}
      fetchCold={false}
    >
      {(row) => {
        const line = firstLineOf(postTextOf(row));
        return (
          <span
            className="min-w-0 truncate"
            data-testid="bot-activity-task-thread"
          >
            {line === null ? "from a thread" : `from thread “${line}”`}
          </span>
        );
      }}
    </ChannelPost>
  );
}

/**
 * The task's agents folded under its row, as the Chats panel lists them in
 * its default view: the tree's order and nesting, archived agents hidden
 * unless one is working or holds something unread or pending.
 */
function TaskAgentRows(props: {
  readonly taskId: string;
  readonly agents: BotTaskAgents;
  readonly agentStates: ReadonlyArray<TaskAgentState>;
  readonly tiers: ReadonlyMap<string, AgentActivityTier>;
  readonly inputNeeded: ReadonlyArray<BotInputNeeded>;
  readonly waitingFresh: boolean;
}): ReactNode {
  const { taskId, agents, tiers, inputNeeded } = props;
  const { nodes, archiveHidden, tree } = agents;
  const stateById = useMemo(
    () =>
      new Map(
        props.agentStates.map((agent) => [
          agent.id,
          withSurfaces(agent.indicator, inputNeeded, agent.id),
        ]),
      ),
    [inputNeeded, props.agentStates],
  );
  const hidden = useMemo(() => {
    const notable = nodes
      .filter(
        (node) =>
          chatDescendantKind(
            stateById.get(node.id) ?? EMPTY_NOTIFICATION_INDICATOR_STATE,
            tiers.get(node.id),
          ) !== null,
      )
      .map((node) => node.id);
    return revealArchiveHiddenIds(archiveHidden, notable, tree);
  }, [archiveHidden, nodes, stateById, tiers, tree]);
  const shown = nodes.filter((node) => !hidden.has(node.id));
  return (
    <ul className="flex flex-col pl-7.5" data-testid="bot-activity-task-agents">
      {shown.map((node) => (
        <li key={node.id}>
          <TaskAgentRow
            taskId={taskId}
            node={node}
            sessionHostId={agents.sessionHostId}
            indicator={
              stateById.get(node.id) ?? EMPTY_NOTIFICATION_INDICATOR_STATE
            }
            tier={tiers.get(node.id)}
            sourcesFresh={
              props.waitingFresh
                ? props.agentStates.find((agent) => agent.id === node.id)
                    ?.fresh === true
                : false
            }
          />
        </li>
      ))}
    </ul>
  );
}

const AGENT_STATE_WORDS: Readonly<Record<ChatDescendantStatusKind, string>> = {
  failure: "needs attention",
  fork: "fork to resolve",
  interview: "waiting on you",
  approval: "approval",
  running: "working",
  background: "working in the background",
  done: "finished",
  "terminal-failure": "terminal failed",
};

/** One agent of the task: its own glyph, its state and since when, opening it in the task. */
function TaskAgentRow(props: {
  readonly taskId: string;
  readonly node: BotTaskAgentNode;
  readonly sessionHostId: string | null;
  readonly indicator: NotificationIndicatorState;
  readonly tier: AgentActivityTier | undefined;
  readonly sourcesFresh: boolean;
}): ReactNode {
  const { taskId, node, sessionHostId } = props;
  const activityCoverage = useAgentActivityCoverage(
    node.ownerHostId ?? sessionHostId,
  );
  const kind = ownChatStatusKind(
    props.indicator,
    props.tier,
    props.sourcesFresh && activityCoverage === "covered"
      ? "covered"
      : "unserved",
  );
  let statusWords = "idle";
  if (kind === "unknown") statusWords = "Status unknown";
  else if (kind !== null) statusWords = AGENT_STATE_WORDS[kind];
  const refs = useMemo(
    () => [{ epicId: taskId, agentId: node.id }],
    [taskId, node.id],
  );
  const [live] = useRegisteredEpicLiveAgents(refs);
  const openRef = useChatRowOpenRef({
    epicId: taskId,
    nodeId: node.id,
    nodeName: node.title,
    ownerHostId: live?.hostId ?? null,
    ownerUserId: live?.userId ?? null,
    sessionHostId,
  });
  const navigate = useNavigate();
  const requestJump = useChatTranscriptJumpStore((state) => state.requestJump);
  return (
    <button
      type="button"
      data-testid="bot-activity-agent"
      data-agent-id={node.id}
      data-kind={kind ?? "idle"}
      onClick={() => {
        const tile = openRef();
        activateTabIntent(
          navigate,
          resourceEpicTabIntent({
            epicId: taskId,
            tabId: null,
            name: undefined,
            focus: NO_FOCUS,
            preparation: { kind: "open-tile", node: tile, gesture: "single" },
            includeNestedFocus: true,
          }),
          undefined,
        );
        if (tile.type === "chat") {
          requestJump(tile.hostId, tile.id, { kind: "end" });
        }
      }}
      style={{ paddingLeft: `${node.depth}rem` }}
      className="flex w-full min-w-0 items-center gap-2 rounded-sm py-1 pr-1 text-left text-ui-xs hover:bg-foreground/6 focus-visible:outline-2 focus-visible:outline-ring"
    >
      <span className="inline-flex size-3.5 shrink-0 items-center justify-center">
        {kind === null || kind === "unknown" ? null : (
          <NestedChatStatusGlyph kind={kind} />
        )}
      </span>
      <span className="min-w-0 flex-1 truncate text-foreground">
        {displayTitle(node.title, "agent")}
      </span>
      <span className="shrink-0 text-muted-foreground">
        {statusWords} · <Age at={node.updatedAt} />
      </span>
    </button>
  );
}

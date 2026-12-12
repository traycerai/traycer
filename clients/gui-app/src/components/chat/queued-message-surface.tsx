import {
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  type DraggableSyntheticListeners,
} from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import {
  AlarmClock,
  Bell,
  Brain,
  Cable,
  ClipboardList,
  GripVertical,
  ChevronDown,
  Inbox,
  ListOrdered,
  Pause,
  Pencil,
  Play,
  SendHorizontal,
  Trash2,
  TriangleAlert,
  Undo2,
} from "lucide-react";
import {
  memo,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { QueueMessageInputContext } from "./queue-message-input-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { DropLine } from "@/components/ui/drop-line";
import { LivePulse } from "@/components/ui/live-pulse";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type {
  ChatActiveTurn,
  OpenChatQueuedItem,
  OpenChatQueuedPromptItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { ComposerContentPreview } from "@/components/chat/composer/composer-content-preview";
import { NotificationDigestCard } from "@/components/chat/notification-digest-card";
import { composerDisplayPlainText } from "@/lib/composer/composer-clipboard";
import {
  isReceivedAgentResponse,
  queuePausedAfterError,
} from "@/components/chat/chat-queue-utils";
import {
  QUEUE_PAUSED_AFTER_ERROR_TOOLTIP,
  QUEUE_PAUSED_BY_ROUTING_TOOLTIP,
} from "@/components/chat/fallback/fallback-copy";
import {
  QUEUED_MESSAGE_DND_MODIFIERS,
  useQueuedMessageReorderDnd,
  useQueuedMessageRowSortable,
  type QueuedMessageDropPreview,
} from "@/components/chat/queued-message-reorder-dnd";
import {
  queueItemSteerLocked,
  useQueuePauseState,
} from "@/components/chat/queued-message-utils";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import {
  MANAGED_COMMAND_OUTPUT_WINDOW_TITLE,
  MANAGED_COMMAND_QUEUED_CHIP_TOOLTIP,
} from "@/lib/managed-commands/managed-command-copy";
import { ManagedCommandMonitorIcon } from "@/components/managed-commands/managed-command-monitor-icon";
import { useManagedCommandDoor } from "@/lib/managed-commands/use-managed-command-door";
import {
  isOptimisticQueuedItem,
  optimisticQueuedItemClientActionId,
} from "@/stores/chats/optimistic-queue";
import type { QueueItemInFlight } from "@/stores/chats/queue-edit-custody";
import { QueuedMessageStagesContext } from "@/components/chat/queued-message-stages";
import { formatClockTime } from "@/lib/relative-time";
import { isDrainingQueueItem } from "@/lib/chat/draining-queue-item";
import { mergeRefs } from "@/lib/merge-refs";
import { cn } from "@/lib/utils";
import {
  CHAT_DOCK_PANEL_LIST,
  CHAT_DOCK_PANEL_ROW,
  CHAT_DOCK_PANEL_ROW_TEXT,
} from "@/components/chat/chat-dock-panel-row";
import { useTileChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind-context";
import { chatNoun } from "@/lib/display-title";

interface QueuedMessageRowActionState {
  readonly canReorder: boolean;
  readonly isSteering: boolean;
  readonly isTransient: boolean;
  readonly isLocked: boolean;
  readonly actionsDisabled: boolean;
  readonly steerNowDisabled: boolean;
}

interface QueuedMessageRowActionStateInput {
  readonly item: OpenChatQueuedItem;
  /** This row's own unanswered mutation, or `null` when it has none. */
  readonly inFlight: QueueItemInFlight | null;
  readonly queueStatus: ChatSessionState["queue"]["status"];
  readonly canReorder: boolean;
  readonly canAct: boolean;
  readonly readOnly: boolean;
  readonly activeTurnStatus: ChatActiveTurn["status"] | null;
  readonly hasSteerRestartPending: boolean;
}

interface QueuedMessageRowChrome {
  readonly showOwnerActions: boolean;
  readonly showManagedCommandCancel: boolean;
  readonly showSignInParkCancel: boolean;
  readonly canAbortSteer: boolean;
}

interface QueuedMessageRowChromeInput {
  readonly promptItem: OpenChatQueuedPromptItem | null;
  readonly receivedAgentResponse: boolean;
  readonly readOnly: boolean;
  readonly canAct: boolean;
  readonly isLocked: boolean;
  /** This row has a mutation of its own the host has not answered. */
  readonly mutationInFlight: boolean;
}

interface QueuedMessageRowContentAgentFold {
  readonly expanded: boolean;
  readonly onToggle: () => void;
}

interface QueuedMessageEditActionCopy {
  readonly label: string;
  readonly title: string;
}

export interface QueuedMessagePanelProps {
  readonly queue: ChatSessionState["queue"];
  readonly activeTurnStatus: ChatActiveTurn["status"] | null;
  readonly canAct: boolean;
  /** The resume frame was dispatched but has not reached authoritative queue state yet. */
  readonly resumeRequested: boolean;
  /** A pause frame was dispatched to supersede the pending resume. */
  readonly keepPausedRequested: boolean;
  readonly readOnly: boolean;
  readonly editingQueueItemId: string | null;
  readonly scrollRegionMaxHeightClass: string;
  /** A hairline above this panel, because a sibling drew before it in the
   *  dock's shared frame (L-97). */
  readonly separated: boolean;
  /**
   * Whether the list is unfolded. Owned by the caller, not the panel (#2441):
   * the panel unmounts whenever the queue drains, so a fold it kept itself
   * came back open with the next queued message.
   */
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPause: () => string | null;
  readonly onResume: () => string | null;
  // Edit / steer are prompt-only by type: a managed-command item carries no
  // message to load into the composer and is never hand-steerable, so the
  // compiler - not a runtime guard - is what keeps it out of these paths.
  // Cancel and reorder stay on the union: both key off `queueItemId` alone and
  // both are offered for managed-command items.
  readonly onEdit: (item: OpenChatQueuedPromptItem) => void;
  readonly onCancel: (item: OpenChatQueuedItem) => void;
  readonly onAbortSteer: (item: OpenChatQueuedPromptItem) => void;
  readonly onReorder: (
    item: OpenChatQueuedItem,
    beforeQueueItemId: string | null,
  ) => void;
  readonly onSteerNow: (item: OpenChatQueuedPromptItem) => void;
}

function queueItemAllowsReorder(item: OpenChatQueuedItem): boolean {
  return !queueItemSteerLocked(item) && item.status !== "injected";
}

export function QueuedMessagePanel(props: QueuedMessagePanelProps) {
  // The received agent rows the user unfolded to read (#2441). Panel-local on
  // purpose: an agent row's default is the one-line one, so forgetting these
  // on a remount costs a click, never room.
  const [expandedQueueItemIds, setExpandedQueueItemIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const toggleExpanded = useCallback((queueItemId: string) => {
    setExpandedQueueItemIds((current) => {
      const next = new Set(current);
      if (!next.delete(queueItemId)) next.add(queueItemId);
      return next;
    });
  }, []);
  // Render the queue in its true order, user-typed and received A2A items
  // alike. Received items render read-only (see QueuedMessageRow) - the user
  // can reorder them but cannot edit, delete, or hand-steer them.
  const items = props.queue.items;
  const actionableItems = useMemo(
    () => items.filter((item) => !isDrainingQueueItem(item)),
    [items],
  );
  const reorderableCount = useMemo(
    () => actionableItems.filter(queueItemAllowsReorder).length,
    [actionableItems],
  );
  const agentCount = useMemo(
    () => items.filter(isReceivedAgentResponse).length,
    [items],
  );
  const queueStatus = props.queue.status;
  const pausedAfterErrorTooltip = queuePausedAfterErrorTooltip(props.queue);
  const hasSteerRestartPending = useMemo(
    () =>
      actionableItems.some(
        (item) =>
          item.kind === "prompt" &&
          item.status === "steer_requested" &&
          item.steerRequest?.mode === "interrupt_restart",
      ),
    [actionableItems],
  );
  const { hasPausableHumanItems, hasPausedItems } =
    useQueuePauseState(actionableItems);
  const reorderDnd = useQueuedMessageReorderDnd({
    items: actionableItems,
    onReorder: props.onReorder,
  });
  const sortableIndexById = useMemo(
    () =>
      new Map<string, number>(
        reorderDnd.sortableItemIds.map((id, index) => [id, index]),
      ),
    [reorderDnd.sortableItemIds],
  );
  const displayDropPreview = useMemo(() => {
    const preview = reorderDnd.dropPreview;
    if (preview === null) return null;
    const index =
      preview.beforeQueueItemId === null
        ? items.length
        : items.findIndex(
            (item) => item.queueItemId === preview.beforeQueueItemId,
          );
    return index < 0 ? null : { ...preview, index };
  }, [items, reorderDnd.dropPreview]);
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    }),
  );
  const rowRefs = useRef<Map<string, HTMLDivElement> | null>(null);
  const registerRowElement = useCallback(
    (queueItemId: string, element: HTMLDivElement | null) => {
      if (rowRefs.current === null) {
        rowRefs.current = new Map();
      }
      const rowElements = rowRefs.current;
      if (element === null) {
        rowElements.delete(queueItemId);
        return;
      }
      rowElements.set(queueItemId, element);
    },
    [],
  );

  useEffect(() => {
    if (props.editingQueueItemId === null) return;
    if (rowRefs.current === null) return;
    const row = rowRefs.current.get(props.editingQueueItemId);
    row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [props.editingQueueItemId, items]);

  if (items.length === 0) return null;

  const list = (
    <DndContext
      sensors={sensors}
      autoScroll={false}
      collisionDetection={reorderDnd.collisionDetection}
      modifiers={QUEUED_MESSAGE_DND_MODIFIERS}
      onDragStart={reorderDnd.handleDragStart}
      onDragMove={reorderDnd.handleDragMove}
      onDragOver={reorderDnd.handleDragOver}
      onDragEnd={reorderDnd.handleDragEnd}
      onDragCancel={reorderDnd.handleDragCancel}
    >
      <SortableContext
        items={[...reorderDnd.sortableItemIds]}
        strategy={verticalListSortingStrategy}
      >
        <div className={CHAT_DOCK_PANEL_LIST}>
          {items.map((item, index) => {
            return (
              <QueuedMessageRow
                key={item.queueItemId}
                item={item}
                index={index}
                sortableIndex={sortableIndexById.get(item.queueItemId) ?? -1}
                orderKey={reorderDnd.orderKey}
                queueStatus={queueStatus}
                pausedAfterErrorTooltip={pausedAfterErrorTooltip}
                canReorder={reorderableCount > 1}
                canAct={props.canAct}
                readOnly={props.readOnly}
                activeTurnStatus={props.activeTurnStatus}
                hasSteerRestartPending={hasSteerRestartPending}
                editing={props.editingQueueItemId === item.queueItemId}
                expanded={expandedQueueItemIds.has(item.queueItemId)}
                onToggleExpanded={toggleExpanded}
                dropPreview={displayDropPreview}
                itemCount={items.length}
                registerRowElement={registerRowElement}
                onEdit={props.onEdit}
                onCancel={props.onCancel}
                onAbortSteer={props.onAbortSteer}
                onSteerNow={props.onSteerNow}
              />
            );
          })}
        </div>
      </SortableContext>
    </DndContext>
  );

  return (
    <Collapsible
      open={props.open}
      onOpenChange={props.onOpenChange}
      data-testid="queued-message-rows"
      className={cn(
        "@container",
        props.separated ? "border-t border-border/50" : null,
        props.readOnly ? "opacity-95" : null,
      )}
      variant="panel"
    >
      <QueuedMessageHeader
        open={props.open}
        count={items.length}
        agentCount={agentCount}
        queueStatus={queueStatus}
        turnRunning={props.activeTurnStatus !== null}
        canPauseQueue={hasPausableHumanItems}
        canResumeQueue={hasPausedItems}
        canAct={props.canAct}
        resumeRequested={props.resumeRequested}
        keepPausedRequested={props.keepPausedRequested}
        readOnly={props.readOnly}
        onPause={props.onPause}
        onResume={props.onResume}
      />
      <CollapsibleContent>
        <div
          data-testid="queued-message-list"
          data-native-scrollbar="true"
          className={cn(
            "overflow-y-auto border-t border-border/50",
            props.scrollRegionMaxHeightClass,
          )}
        >
          {list}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * A Paused pill's tooltip when the queue is held after a failed turn
 * (`queuePausedAfterError`), or `null` for any other pause. The transcript
 * draws no separate card for such a hold on a line that sends the reason
 * (`queuePausedNoticeHidden`), so this tooltip is where it is said.
 *
 * Read off the queue alone, like the pill. A routing pause gets one sentence
 * for all of its states (`QUEUE_PAUSED_BY_ROUTING_TOOLTIP`): whether routing
 * is still holding the queue is not something the absence of a routing card
 * can prove - a retry draws no card, and the frame is withdrawn while the
 * replacement runs - and even within one traversal a rejected row is not
 * released with the rest (F9/F10).
 */
function queuePausedAfterErrorTooltip(
  queue: ChatSessionState["queue"],
): string | null {
  if (!queuePausedAfterError(queue)) return null;
  return queue.pausedReason === "routing"
    ? QUEUE_PAUSED_BY_ROUTING_TOOLTIP
    : QUEUE_PAUSED_AFTER_ERROR_TOOLTIP;
}

function queueHeaderTooltip(input: {
  readonly queueStatus: ChatSessionState["queue"]["status"];
  readonly showPauseQueueButton: boolean;
  readonly showResumeQueueButton: boolean;
  readonly resumeRequested: boolean;
  readonly keepPausedRequested: boolean;
}): string | null {
  if (input.keepPausedRequested) {
    return "The queue will remain paused";
  }
  if (input.resumeRequested) {
    return "Keep queued messages paused";
  }
  if (input.showResumeQueueButton) {
    return "Resume held queued messages";
  }
  if (input.showPauseQueueButton) {
    return "Pause human queued messages";
  }
  if (input.queueStatus === "running") {
    return "Queued prompts run after the active turn unless a frozen row is being steered into it";
  }
  if (input.queueStatus === "paused") {
    return "Resume to continue sending queued messages";
  }
  return null;
}

function queueHeaderAnnouncement(input: {
  readonly resumeRequested: boolean;
  readonly keepPausedRequested: boolean;
}): string {
  if (input.keepPausedRequested) {
    return "Queue will stay paused.";
  }
  if (input.resumeRequested) {
    return "Queued messages will send when ready.";
  }
  return "";
}

function messageCount(count: number): string {
  return count === 1 ? "1 message" : `${count} messages`;
}

/**
 * The header's count, split once agents are in it (#2441): "2 messages · 12
 * from agents" says how much of the queue is the user's own pending sends and
 * how much is replies they only read.
 */
function queueHeaderSummary(input: {
  readonly count: number;
  /** How many of `count` are received agent messages. */
  readonly agentCount: number;
  readonly resumeRequested: boolean;
  readonly keepPausedRequested: boolean;
}): string {
  if (input.keepPausedRequested) {
    return "Staying paused";
  }
  if (input.resumeRequested) {
    return "Will send when ready";
  }
  if (input.agentCount === 0) {
    return messageCount(input.count);
  }
  const fromAgents =
    input.agentCount === 1
      ? "1 from an agent"
      : `${input.agentCount} from agents`;
  if (input.agentCount === input.count) {
    return `${messageCount(input.count)} from ${input.count === 1 ? "an agent" : "agents"}`;
  }
  return `${messageCount(input.count - input.agentCount)} · ${fromAgents}`;
}

function QueueResumeIcon(props: { readonly pending: boolean }) {
  if (props.pending) {
    return (
      <AgentSpinningDots
        className={undefined}
        testId="queue-resume-spinner"
        variant={undefined}
      />
    );
  }
  return <Play className="size-3.5" />;
}

function KeepPausedIcon(props: { readonly pending: boolean }) {
  if (props.pending) {
    return (
      <AgentSpinningDots
        className={undefined}
        testId="queue-keep-paused-spinner"
        variant={undefined}
      />
    );
  }
  return <Pause className="size-3.5" />;
}

/**
 * The queue's own controls: the live announcement, the viewer notice and
 * Pause / Resume / Keep paused.
 *
 * A component rather than JSX inside the header because the queue is a dock
 * member now (L-139) and can stand as a pill: while its pill is the open one
 * the panel below has no header at all, and these controls are portalled to
 * the right end of the pill row instead (L-142). One definition, two homes.
 */
function QueuedMessageQueueControls(props: {
  readonly canAct: boolean;
  readonly readOnly: boolean;
  readonly resumeRequested: boolean;
  readonly keepPausedRequested: boolean;
  readonly showResumeQueueButton: boolean;
  readonly showPauseQueueButton: boolean;
  readonly onPause: () => string | null;
  readonly onResume: () => string | null;
}) {
  const {
    canAct,
    readOnly,
    resumeRequested,
    keepPausedRequested,
    showResumeQueueButton,
    showPauseQueueButton,
    onPause,
    onResume,
  } = props;
  const showKeepPausedButton = resumeRequested || keepPausedRequested;
  const resumePending = resumeRequested && !keepPausedRequested;
  const announcement = queueHeaderAnnouncement({
    resumeRequested,
    keepPausedRequested,
  });
  return (
    <>
      <span className="sr-only" aria-live="polite">
        {announcement}
      </span>
      {readOnly ? (
        <span className="flex shrink-0 items-center px-3 text-ui-xs text-muted-foreground">
          Owner manages queue
        </span>
      ) : null}
      {showResumeQueueButton ? (
        <div className="flex shrink-0 items-center gap-1 pr-1.5">
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="h-7 shrink-0"
            disabled={!canAct || showKeepPausedButton}
            onClick={() => {
              onResume();
            }}
            data-testid="resume-queue-button"
          >
            <QueueResumeIcon pending={resumePending} />
            Resume
          </Button>
          {showKeepPausedButton ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="h-7 shrink-0"
              disabled={!canAct || keepPausedRequested}
              onClick={() => {
                onPause();
              }}
              data-testid="keep-paused-queue-button"
            >
              <KeepPausedIcon pending={keepPausedRequested} />
              Keep paused
            </Button>
          ) : null}
        </div>
      ) : null}
      {showPauseQueueButton ? (
        <div className="flex shrink-0 items-center pr-1.5">
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="h-7 shrink-0"
            disabled={!canAct}
            onClick={() => {
              onPause();
            }}
            data-testid="pause-queue-button"
          >
            <Pause className="size-3.5" />
            Pause
          </Button>
        </div>
      ) : null}
    </>
  );
}

/**
 * The queue row's header on its own - the collapsed strip with its count, its
 * status word and its Pause/Resume controls.
 *
 * Exported for the layout editor's PICTURE of the Full-row queue, which wants
 * the header and nothing under it: mounting the whole panel there would drag a
 * `DndContext` and a sortable list into a specimen that can never be dragged.
 */
export function QueuedMessageHeader(props: {
  readonly open: boolean;
  readonly count: number;
  /** How many of `count` are received agent messages. */
  readonly agentCount: number;
  readonly queueStatus: ChatSessionState["queue"]["status"];
  /**
   * This chat's turn is running. A runnable queue with no turn running is not
   * moving: its dispatch is held, as through a rate-limit wait.
   */
  readonly turnRunning: boolean;
  readonly canPauseQueue: boolean;
  readonly canResumeQueue: boolean;
  readonly canAct: boolean;
  readonly resumeRequested: boolean;
  readonly keepPausedRequested: boolean;
  readonly readOnly: boolean;
  readonly onPause: () => string | null;
  readonly onResume: () => string | null;
}) {
  const {
    count,
    agentCount,
    queueStatus,
    turnRunning,
    canPauseQueue,
    canResumeQueue,
    canAct,
    resumeRequested,
    keepPausedRequested,
    readOnly,
    onPause,
    onResume,
    open,
  } = props;
  const showResumeQueueButton = canResumeQueue && !readOnly;
  const showPauseQueueButton =
    !showResumeQueueButton && canPauseQueue && !readOnly;
  const summary = queueHeaderSummary({
    count,
    agentCount,
    resumeRequested,
    keepPausedRequested,
  });
  const tooltip = queueHeaderTooltip({
    queueStatus,
    showPauseQueueButton,
    showResumeQueueButton,
    resumeRequested,
    keepPausedRequested,
  });

  const header = (
    <div className="flex items-stretch" data-testid="queued-message-header">
      {/* On the collapse trigger, not the header strip: the strip also holds
          Resume/Pause, and a strip-wide trigger surfaced this queue-state text
          while hovering either of those buttons. */}
      <TooltipWrapper
        label={tooltip}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <CollapsibleTrigger
          className="group/queue flex min-w-0 flex-1 items-center text-left"
          data-testid="queued-message-header-toggle"
          variant="panel"
        >
          <ChevronDown
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-muted-foreground/70 transition-transform",
              open ? null : "-rotate-90",
            )}
          />
          {queueStatus === "running" ? (
            <LivePulse
              size="xs"
              tone="active"
              running={turnRunning}
              ariaLabel="Queue running"
              className={undefined}
            />
          ) : null}
          <span className="shrink-0 text-ui-xs font-medium text-foreground/85">
            Message queue
          </span>
          <span
            aria-hidden
            data-testid="queued-message-header-divider"
            className="shrink-0 text-muted-foreground/40"
          >
            ·
          </span>
          <ListOrdered
            className="size-3.5 shrink-0 text-muted-foreground/70"
            data-testid="queued-message-header-status-icon"
            aria-hidden
          />
          <span className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground">
            {summary}
          </span>
        </CollapsibleTrigger>
      </TooltipWrapper>
      <QueuedMessageQueueControls
        canAct={canAct}
        readOnly={readOnly}
        resumeRequested={resumeRequested}
        keepPausedRequested={keepPausedRequested}
        showResumeQueueButton={showResumeQueueButton}
        showPauseQueueButton={showPauseQueueButton}
        onPause={onPause}
        onResume={onResume}
      />
    </div>
  );

  return header;
}

const QueuedMessageRow = memo(function QueuedMessageRow(props: {
  readonly item: OpenChatQueuedItem;
  readonly index: number;
  /** Host-actionable order, excluding display-only carry rows. */
  readonly sortableIndex: number;
  readonly orderKey: string;
  readonly queueStatus: ChatSessionState["queue"]["status"];
  /**
   * A Paused pill's tooltip when the queue is held because the last turn
   * failed, or `null` (`queuePausedAfterErrorTooltip`).
   */
  readonly pausedAfterErrorTooltip: string | null;
  readonly canReorder: boolean;
  readonly canAct: boolean;
  readonly readOnly: boolean;
  readonly activeTurnStatus: ChatActiveTurn["status"] | null;
  readonly hasSteerRestartPending: boolean;
  readonly editing: boolean;
  /** A received agent row the user unfolded; meaningless for other rows. */
  readonly expanded: boolean;
  readonly onToggleExpanded: (queueItemId: string) => void;
  readonly dropPreview: QueuedMessageDropPreview | null;
  readonly itemCount: number;
  readonly registerRowElement: (
    queueItemId: string,
    element: HTMLDivElement | null,
  ) => void;
  readonly onEdit: (item: OpenChatQueuedPromptItem) => void;
  readonly onCancel: (item: OpenChatQueuedItem) => void;
  readonly onAbortSteer: (item: OpenChatQueuedPromptItem) => void;
  readonly onSteerNow: (item: OpenChatQueuedPromptItem) => void;
}) {
  const {
    item,
    index,
    sortableIndex,
    orderKey,
    queueStatus,
    pausedAfterErrorTooltip,
    canReorder,
    canAct,
    readOnly: panelReadOnly,
    activeTurnStatus,
    hasSteerRestartPending,
    editing,
    expanded,
    onToggleExpanded,
    dropPreview,
    itemCount,
    registerRowElement,
    onEdit,
    onCancel,
    onAbortSteer,
    onSteerNow,
  } = props;
  const readOnly = panelReadOnly || isDrainingQueueItem(item);
  const stages = use(QueuedMessageStagesContext);
  const inFlight = stages.inFlight.get(item.queueItemId) ?? null;
  const optimisticActionId = optimisticQueuedItemClientActionId(
    item.queueItemId,
  );
  const deliveryUnconfirmed =
    optimisticActionId !== null &&
    stages.unconfirmedSendActionIds.has(optimisticActionId);
  const actionState = queuedMessageRowActionState({
    item,
    inFlight,
    queueStatus,
    canReorder,
    canAct,
    readOnly,
    activeTurnStatus,
    hasSteerRestartPending,
  });
  const rowSortable = useQueuedMessageRowSortable({
    queueItemId: item.queueItemId,
    index: sortableIndex,
    orderKey,
    disabled: !actionState.canReorder,
  });
  const handleRegisteredRowRef = useCallback(
    (element: HTMLDivElement | null) => {
      registerRowElement(item.queueItemId, element);
    },
    [item.queueItemId, registerRowElement],
  );
  const rowRef = useMemo(
    () =>
      mergeRefs<HTMLDivElement>(rowSortable.setNodeRef, handleRegisteredRowRef),
    [handleRegisteredRowRef, rowSortable.setNodeRef],
  );
  // The prompt-only affordances (edit / steer / abort-steer) close over the
  // narrowed item, so a managed-command row cannot reach them even if a future
  // change accidentally rendered their buttons.
  const promptItem = item.kind === "prompt" ? item : null;
  const handleEdit = useCallback(() => {
    if (promptItem === null) return;
    onEdit(promptItem);
  }, [onEdit, promptItem]);
  const handleCancel = useCallback(() => {
    onCancel(item);
  }, [onCancel, item]);
  const handleSteerNow = useCallback(() => {
    if (promptItem === null) return;
    onSteerNow(promptItem);
  }, [onSteerNow, promptItem]);
  const handleAbortSteer = useCallback(() => {
    if (promptItem === null) return;
    onAbortSteer(promptItem);
  }, [onAbortSteer, promptItem]);
  const receivedAgentResponse = isReceivedAgentResponse(item);
  const handleToggleExpanded = useCallback(() => {
    onToggleExpanded(item.queueItemId);
  }, [onToggleExpanded, item.queueItemId]);
  const editActionCopy = queuedMessageEditActionCopy(item);
  const statusLabel = queuedMessageStatusLabel(item);
  const localMark = queuedMessageLocalMark(item, {
    inFlight,
    deliveryUnconfirmed,
  });
  const statusTooltip = queuedMessageStatusTooltip(item, {
    inFlight,
    pausedAfterErrorTooltip,
  });
  // The pill's tooltip says why the queue is held after a failed turn exactly
  // when it shows `pausedAfterErrorTooltip`: a paused row with nothing of this
  // device's own in flight.
  const pauseReasonInTooltip =
    item.status === "paused" &&
    inFlight === null &&
    pausedAfterErrorTooltip !== null;
  const showDropIndicatorBefore = dropPreview?.index === index;
  const showDropIndicatorAfter = shouldShowDropIndicatorAfter({
    dropPreview,
    itemCount,
    index,
  });
  const chrome = queuedMessageRowChrome({
    promptItem,
    receivedAgentResponse,
    readOnly,
    canAct,
    isLocked: actionState.isLocked,
    mutationInFlight: inFlight !== null,
  });

  return (
    <div
      ref={rowRef}
      style={rowSortable.style}
      className={cn(
        "group relative",
        CHAT_DOCK_PANEL_ROW,
        // The four sibling panels all reveal the row under the pointer; this
        // one is the only list of PROSE, so it needs the fill most and had
        // none.
        // muted-fill-ok: row inside the canvas-surface panel above; --canvas never equals --muted
        "hover:bg-muted/40",
        // The hairline `divide-y` used to draw, moved OUT of flow into the
        // list's `gap-0.5` so it costs no height: a 1px rule per boundary is
        // what broke "N one-line rows measure the same in all five" at every
        // N above one. Two wrapped messages would otherwise be separated by
        // 1.875px while their own lines are 15px apart, and read as one
        // paragraph.
        "before:pointer-events-none before:absolute before:inset-x-2 before:-top-px before:h-px before:bg-border/40 first:before:hidden",
        editing ? "bg-primary/5" : null,
        actionState.isTransient ? "opacity-80" : null,
        rowSortable.isDragSource ? "opacity-50" : null,
      )}
      data-testid="queued-message-row"
      data-editing={editing ? "true" : "false"}
      data-dragging={rowSortable.isDragSource ? "true" : "false"}
      data-drop-target={rowSortable.isDropTarget ? "true" : "false"}
      aria-busy={actionState.isSteering || inFlight !== null}
    >
      <QueuedMessageDropIndicator
        visible={showDropIndicatorBefore}
        edge="top"
      />
      <QueuedMessageDragHandle
        visible={!readOnly}
        disabled={!actionState.canReorder}
        setHandleElement={rowSortable.setActivatorNodeRef}
        listeners={rowSortable.listeners}
      />
      <QueuedMessageRowContent
        item={item}
        statusLabel={statusLabel}
        statusTooltip={statusTooltip}
        localMark={localMark}
        pauseReasonInTooltip={pauseReasonInTooltip}
        actionState={actionState}
        showOwnerActions={chrome.showOwnerActions}
        showManagedCommandCancel={chrome.showManagedCommandCancel}
        showSignInParkCancel={chrome.showSignInParkCancel}
        canAbortSteer={chrome.canAbortSteer}
        agentFold={
          receivedAgentResponse
            ? { expanded, onToggle: handleToggleExpanded }
            : null
        }
        editActionCopy={editActionCopy}
        handleEdit={handleEdit}
        handleCancel={handleCancel}
        handleAbortSteer={handleAbortSteer}
        handleSteerNow={handleSteerNow}
      />
      <QueuedMessageDropIndicator
        visible={showDropIndicatorAfter}
        edge="bottom"
      />
    </div>
  );
});

function QueuedMessageRowContent(props: {
  readonly item: OpenChatQueuedItem;
  readonly statusLabel: QueuedMessageStatusLabel;
  /** Why the status is what it is, where the label alone does not say. */
  readonly statusTooltip: string | null;
  readonly localMark: QueuedMessageLocalMark | null;
  /** Whether the tooltip already says the queue is held after a failed turn. */
  readonly pauseReasonInTooltip: boolean;
  readonly actionState: QueuedMessageRowActionState;
  readonly showOwnerActions: boolean;
  readonly showManagedCommandCancel: boolean;
  readonly showSignInParkCancel: boolean;
  readonly canAbortSteer: boolean;
  /**
   * A received agent row's fold (#2441), or `null` for every other row. Such
   * a row is one line until the user clicks its text, because twenty agent
   * replies at three lines each are mostly prose nobody acts on from here.
   */
  readonly agentFold: QueuedMessageRowContentAgentFold | null;
  /** `null` when the row offers no Edit. */
  readonly editActionCopy: QueuedMessageEditActionCopy | null;
  readonly handleEdit: () => void;
  readonly handleCancel: () => void;
  readonly handleAbortSteer: () => void;
  readonly handleSteerNow: () => void;
}) {
  const item = props.item;
  const showCancelOnly =
    props.showManagedCommandCancel || props.showSignInParkCancel;
  const framed =
    props.showOwnerActions || showCancelOnly || props.canAbortSteer;
  const compact = agentFoldCompact(props.agentFold);

  return (
    <div className="min-w-0 flex-1">
      <div
        className={cn(
          // `-my-0.5 py-0.5`: the floated toolbar's frame overhangs its own
          // margin box by `p-0.5` a side (see `QueuedMessageFloatingChrome`),
          // and `overflow-y-auto` clips at the PADDING edge, so without room
          // there the frame's bottom border was cut off. The padding is that
          // room and the negative margin hands it back, so the row measures
          // what it did.
          "-my-0.5 py-0.5 pr-1 wrap-break-word",
          compact ? CONTENT_SCROLL_COMPACT : CONTENT_SCROLL_FULL,
          CHAT_DOCK_PANEL_ROW_TEXT,
        )}
        data-testid="queued-message-content-scroll"
        data-native-scrollbar="true"
        data-compact={String(compact)}
      >
        <QueuedMessageProvenanceChip item={item} />
        <QueuedMessageFloatingChrome framed={framed}>
          <QueuedMessageStatusBadge
            label={props.statusLabel}
            tooltip={props.statusTooltip}
            pulsing={props.actionState.isSteering}
            localMark={props.localMark}
            embedded={framed}
          />
          {props.showOwnerActions ? (
            <QueuedMessageRowActions
              actionsDisabled={props.actionState.actionsDisabled}
              steerNowDisabled={props.actionState.steerNowDisabled}
              editCopy={props.editActionCopy}
              onEdit={props.handleEdit}
              onCancel={props.handleCancel}
              onSteerNow={props.handleSteerNow}
            />
          ) : null}
          {showCancelOnly ? (
            <ManagedCommandCancelButton
              kind={cancelOnlyKind(item)}
              onCancel={props.handleCancel}
            />
          ) : null}
          {props.canAbortSteer ? (
            <QueuedMessageAbortSteerButton
              onAbortSteer={props.handleAbortSteer}
            />
          ) : null}
        </QueuedMessageFloatingChrome>
        <QueuedMessageRowText item={item} agentFold={props.agentFold} />
      </div>
      {/* A folded agent row is one line, its held reason included: the
          reason comes back with the rest of the message when it is unfolded
          (#2441). */}
      {compact ? null : (
        <QueuedMessageFallbackReason
          item={item}
          pauseReasonInTooltip={props.pauseReasonInTooltip}
        />
      )}
    </div>
  );
}

/** A row's text at its usual three-line cap. */
const CONTENT_SCROLL_FULL = "max-h-[calc(3lh+--spacing(1))] overflow-y-auto";
/**
 * A folded agent row's box. NOT clipped (#2441): the sender chip
 * and the status toolbar float in this box and are taller than a text line,
 * so a one-line cap here cropped them, and at a narrow width wrapped them out
 * of sight altogether. `flow-root` contains the floats instead, and the one
 * line is the PROSE's limit (`COMPACT_PREVIEW`), so a row the width can hold
 * on one line measures exactly what a three-line row with one line does.
 */
const CONTENT_SCROLL_COMPACT = "flow-root";
/**
 * The folded prose (plain text): one line, ellipsized, never taller than that
 * line. It is
 * a formatting context of its own, so it sits BESIDE the floats; its minimum
 * width is what sends it below them, at full width, once the space beside
 * them is too narrow to read (a 239px pane), rather than shrinking it to
 * nothing. `min(6rem, 100%)`, never a bare `6rem`: the floor is capped at the
 * row's own width, so no pane is narrow enough for it to push the row wider.
 */
const COMPACT_PREVIEW = "line-clamp-1 max-h-[1lh] min-w-[min(6rem,100%)]";

function agentFoldCompact(
  fold: QueuedMessageRowContentAgentFold | null,
): boolean {
  return fold !== null && !fold.expanded;
}

function QueuedMessageRowText(props: {
  readonly item: OpenChatQueuedItem;
  readonly agentFold: QueuedMessageRowContentAgentFold | null;
}): ReactNode {
  const item = props.item;
  if (item.kind === "notification-digest") {
    // The one host-authored item that carries its content: its rows.
    return <NotificationDigestCard item={item} />;
  }
  if (item.kind !== "prompt") {
    // The other host-authored items (a shell's update, a forward's
    // interruption) are content-free: the label is all they carry.
    return <span className="text-muted-foreground">{item.description}</span>;
  }
  if (agentFoldCompact(props.agentFold)) {
    // Plain text, not the rich preview: a clamped rich preview still renders
    // every link in the message, so a link past the one visible line would be
    // focusable and activatable with nothing on screen to show it (#2441).
    // The folded row is something to click open, not to act inside.
    return (
      <QueuedMessageAgentFoldToggle fold={props.agentFold}>
        <div
          className={cn("text-foreground", COMPACT_PREVIEW)}
          data-testid="queued-message-content-preview"
        >
          {composerDisplayPlainText(item.message.content) || "Queued message"}
        </div>
      </QueuedMessageAgentFoldToggle>
    );
  }
  return (
    <QueuedMessageAgentFoldToggle fold={props.agentFold}>
      <ComposerContentPreview
        content={item.message.content}
        emptyLabel="Queued message"
        testId="queued-message-content-preview"
        className={undefined}
      />
    </QueuedMessageAgentFoldToggle>
  );
}

/** Whether a click inside `toggle` landed on a link or button within it. */
function clickFromNestedControl(
  target: EventTarget,
  toggle: HTMLElement,
): boolean {
  if (!(target instanceof Element)) return false;
  const control = target.closest("a, button, [role='button']");
  return control !== null && control !== toggle;
}

/**
 * The click target that folds and unfolds a received agent row's text, or the
 * text alone for every other row.
 *
 * A `role="button"` div rather than a `<button>`: the preview renders block
 * paragraphs and lists, which a `<button>` may not contain. The floated chip
 * and toolbar stay OUTSIDE it, so the sender badge's tooltip and the row's
 * controls are never part of this control's name or its click.
 */
function QueuedMessageAgentFoldToggle(props: {
  readonly fold: QueuedMessageRowContentAgentFold | null;
  readonly children: ReactNode;
}): ReactNode {
  const fold = props.fold;
  if (fold === null) return props.children;
  return (
    <div
      role="button"
      tabIndex={0}
      aria-expanded={fold.expanded}
      className="cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      data-testid="queued-message-agent-fold"
      onClick={(event) => {
        // A link in the message is its own control: following it must not
        // also fold or unfold the row it sits in.
        if (clickFromNestedControl(event.target, event.currentTarget)) return;
        fold.onToggle();
      }}
      onKeyDown={(event) => {
        // Only keys aimed at the toggle itself, once per press: Enter on a
        // focused link inside belongs to the link, and a held key would
        // otherwise flicker the row.
        if (event.target !== event.currentTarget || event.repeat) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        fold.onToggle();
      }}
    >
      {props.children}
    </div>
  );
}

/**
 * The host's queue-wide pause notes: the sentences a pause stamps on every held
 * row that has no reason of its own, and that the Paused pill's tooltip or the
 * routing card already say. The host's text, matched here to be LEFT
 * OUT, never copy this client renders - which is why it lives beside the one
 * comparison rather than in the fallback vocabulary module. The GUI's own
 * copies, because the wire carries no kind for a row's `fallbackReason`: a
 * sentence not listed here is drawn, never dropped.
 *
 * - The errored-turn pause: the host's `ERRORED_TURN_QUEUE_PAUSE_REASON`,
 *   verbatim since #4505 (2026-07-18).
 * - The routing hold: `FALLBACK_HOLD_QUEUE_PAUSE_REASON`, in this wording since
 *   the routing rename (2026-09-27), the same host change that first publishes
 *   `pausedReason`.
 * - The routing hold as hosts from #5608 (2026-09-13) until that rename wrote
 *   it (`LEGACY_FALLBACK_HOLD_QUEUE_PAUSE_REASON`), which a row held across an
 *   upgrade in the middle of a traversal still carries.
 */
const QUEUE_WIDE_PAUSE_HOST_REASONS: ReadonlySet<string> = new Set([
  "Queue paused because the previous turn ended with an error.",
  "Queue paused while routing recovers the failed turn.",
  "Queue paused while the host tries a fallback for the failed turn.",
]);

// These reasons are stored verbatim so older hosts can resume the same queue.
// Each label names the chat by its kind ("the bot closed").
const QUEUE_ROW_REASON_LABELS: ReadonlyMap<string, (noun: string) => string> =
  new Map([
    [
      "Queue paused: this message's settings are not supported on the provider the chat switched to, so it was left on the previous one. Resume it to run it anyway.",
      (noun) =>
        `Queue paused: this message's settings are not supported on the provider the ${noun} switched to, so it was left on the previous one. Resume it to run it anyway.`,
    ],
    [
      "This message was accepted but did not start before the chat closed. Resume the queue to send it.",
      (noun) =>
        `This message was accepted but did not start before the ${noun} closed. Resume the queue to send it.`,
    ],
  ]);

/**
 * The host's per-row note on why the row is held (`item.fallbackReason`).
 *
 * Omitted only when it says what the pill's tooltip already says (clutter
 * cuts, 2026-09-27): on a row held after a failed turn, a queue-wide pause note -
 * the errored-turn sentence, or the routing hold's while the routing card is
 * on screen saying the same - is stamped on every held row, the same fact once
 * per row. Every other reason is drawn there too - a pause keeps a row's
 * earlier reason (a leftover steer, a downgrade), and a restamp the new
 * provider rejected is stamped under a routing pause - since each says
 * something the pill does not. The wire gives the reason no kind, so the
 * queue-wide notes are recognised by the GUI's own copies of them.
 */
function QueuedMessageFallbackReason(props: {
  readonly item: OpenChatQueuedItem;
  readonly pauseReasonInTooltip: boolean;
}) {
  const chatKind = useTileChatTitleKind();
  if (props.item.kind !== "prompt") return null;
  const reason = props.item.fallbackReason?.trim();
  if (!reason) return null;
  if (props.pauseReasonInTooltip && QUEUE_WIDE_PAUSE_HOST_REASONS.has(reason)) {
    return null;
  }
  return (
    <p className="mt-1 text-ui-xs text-muted-foreground wrap-break-word">
      {QUEUE_ROW_REASON_LABELS.get(reason)?.(chatNoun(chatKind)) ?? reason}
    </p>
  );
}

/**
 * The row's provenance marker, as a chip the message wraps around (L-172).
 *
 * It used to be a line of its own above the message. That made a queue with
 * one received agent response 54.5px against every other one-row panel's
 * 41.25px, so switching the pill from Background to Queue moved the
 * composer's upper edge by 13.25px - three times the original jump.
 * L-171 exempted the two-line case by fiat; L-172 narrows the
 * exemption, because the exemption did not make the jump go away.
 *
 * A float rather than an inline span, and the mirror of the toolbar floating
 * into the same scroll box from the other side: the message is a block
 * (`ComposerContentPreview` renders paragraphs), so an in-flow inline chip
 * before it would still start the text on a second line. Floated, the text
 * wraps around it and a one-line message stays one line.
 *
 * `max-h-[3lh]` is untouched. A queued message is the user's own text and the
 * one thing in the dock they may need to READ before deciding to edit or
 * cancel it, so the answer to "one line or two" is neither: metadata gives up
 * its line, content keeps its three. A received agent message is the
 * exception (#2441): the user can only reorder it, so it is one line until
 * clicked, and the chip is what that one line leads with.
 */

/** The one badge a queued row's provenance calls for, or `null` for none. */
function queuedMessageProvenanceBadge(item: OpenChatQueuedItem): ReactNode {
  if (isReceivedAgentResponse(item))
    return <ReceivedAgentBadge sender={item.sender} />;
  if (item.kind === "managed-command")
    return (
      <ManagedCommandBadge
        commandId={item.commandId}
        monitoring={item.monitoring}
        hostId={item.hostId}
      />
    );
  if (item.kind === "port-forward") return <PortForwardBadge />;
  if (item.kind === "conversation-message") return <ConversationMessageBadge />;
  if (item.kind === "task-checkin") return <TaskCheckinBadge />;
  if (item.kind === "task-overdue") return <TaskOverdueBadge />;
  if (item.kind === "memory-curation") return <MemoryCurationBadge />;
  if (item.kind === "notification-digest") return <NotificationDigestBadge />;
  return null;
}

function QueuedMessageProvenanceChip(props: {
  readonly item: OpenChatQueuedItem;
}): ReactNode {
  const badge = queuedMessageProvenanceBadge(props.item);
  if (badge === null) return null;
  return (
    <span
      // `max-w-full`: a sender's name is a chat title and can be wider than a
      // narrow row, so the chip is held to the row and its name truncates
      // rather than scrolling the whole list sideways (#2441).
      className="float-left mr-1 inline-flex max-w-full"
      data-testid="queued-message-provenance-chip"
    >
      {badge}
    </span>
  );
}

/**
 * Provenance marker for a pending shell output delivery (a watcher's log
 * digest, a backgrounded shell's completion digest). Distinct tone from
 * `ReceivedAgentBadge` so the two system-owned row kinds stay tellable apart.
 *
 * Also a door: clicking it opens or focuses that shell's output
 * window, so a human who wants to see what the agent is about to read does not
 * have to find the row in the sidebar first. The label names the shell either
 * way; only the glyph waits on the monitor flag, which a delivery queued by an
 * older build does not carry - it gets the neutral terminal glyph rather than a
 * guessed one.
 */
export function ManagedCommandBadge(props: {
  readonly commandId: string;
  readonly monitoring: boolean | null;
  /** The host the shell runs on when it is not this tab's; see the door. */
  readonly hostId: string | null;
}) {
  const openOutput = useManagedCommandDoor();

  return (
    <TooltipWrapper
      label={MANAGED_COMMAND_QUEUED_CHIP_TOOLTIP}
      side="top"
      sideOffset={6}
      align={undefined}
    >
      <button
        type="button"
        className="inline-flex shrink-0 items-center gap-1 rounded-sm border border-border/60 bg-muted/60 px-1.5 py-0.5 text-ui-xs font-medium text-muted-foreground enabled:hover:text-foreground"
        data-testid="queued-managed-command-badge"
        disabled={openOutput === null}
        onClick={() => {
          openOutput?.(props.commandId, props.hostId);
        }}
      >
        {/* An unrecorded flag renders NO glyph: the label already names the
            shell, and the terminal glyph is reserved for the Terminals
            surface (see managed-command-monitor-icon.tsx). */}
        {props.monitoring === null ? null : (
          // Speaks, unlike every row glyph: this chip's label is the constant
          // "Shell output", so nothing else here says whether the shell was
          // watching.
          <ManagedCommandMonitorIcon
            monitoring={props.monitoring}
            decorative={false}
            className={undefined}
          />
        )}
        <span>{MANAGED_COMMAND_OUTPUT_WINDOW_TITLE}</span>
      </button>
    </TooltipWrapper>
  );
}

/**
 * Provenance marker for a port forward's one notification - it went
 * `interrupted` - waiting to reach its agent.
 *
 * NOT a door, which is the whole reason this is its own queue item rather than
 * a shell one under a borrowed key: a shell chip opens that shell's output
 * window, and a forward has none. The forward's own row in the Background
 * panel is where its reason and recent events are.
 */
function PortForwardBadge() {
  return (
    <TooltipWrapper
      label="A port forward was interrupted. The agent is told once, when this is delivered."
      side="top"
      sideOffset={6}
      align={undefined}
    >
      <Badge variant="muted" data-testid="queued-port-forward-badge">
        <Cable aria-hidden />
        Port forward
      </Badge>
    </TooltipWrapper>
  );
}

/**
 * A human's message in a bot conversation waiting to reach the bot (a
 * `conversation-message` item on the bot's trunk). Content-free like the
 * port-forward chip: the message itself is read from the conversation record
 * when it is delivered.
 */
function ConversationMessageBadge() {
  return (
    <TooltipWrapper
      label="A message from a conversation is waiting for the bot's next turn."
      side="top"
      sideOffset={6}
      align={undefined}
    >
      <Badge variant="muted" data-testid="queued-conversation-message-badge">
        <Inbox aria-hidden />
        Conversation
      </Badge>
    </TooltipWrapper>
  );
}

/**
 * A check-in on the tasks a bot tracks, waiting for the bot's next turn (a
 * `task-checkin` item on the bot's trunk). Content-free like the two chips
 * above it: the report is composed when the item is delivered, from whatever
 * has changed by then.
 */
function TaskCheckinBadge() {
  return (
    <TooltipWrapper
      label="A check-in on the bot's tasks is waiting for its next turn."
      side="top"
      sideOffset={6}
      align={undefined}
    >
      <Badge variant="muted" data-testid="queued-task-checkin-badge">
        <ClipboardList aria-hidden />
        Check-in
      </Badge>
    </TooltipWrapper>
  );
}

/**
 * A notice that one of the bot's tasks is overdue for its check-in, waiting
 * for the bot's next turn (a `task-overdue` item on the bot's trunk).
 * Content-free like the check-in chip: which tasks are overdue is read when
 * the item is delivered.
 */
function TaskOverdueBadge() {
  return (
    <TooltipWrapper
      label="A task's check-in is overdue; the bot is told on its next turn."
      side="top"
      sideOffset={6}
      align={undefined}
    >
      <Badge variant="muted" data-testid="queued-task-overdue-badge">
        <AlarmClock aria-hidden />
        Overdue
      </Badge>
    </TooltipWrapper>
  );
}

/**
 * The ask that the main bot tidy the common memory, waiting for
 * its next turn (a `memory-curation` item on the main bot's trunk).
 * Content-free like the check-in chip: how far over the memory is is read
 * when the item is delivered.
 */
function MemoryCurationBadge() {
  return (
    <TooltipWrapper
      label="Common memory is over its limit; the bot is asked to tidy it on its next turn."
      side="top"
      sideOffset={6}
      align={undefined}
    >
      <Badge variant="muted" data-testid="queued-memory-curation-badge">
        <Brain aria-hidden />
        Memory
      </Badge>
    </TooltipWrapper>
  );
}

/**
 * A digest of the person's notifications, waiting for the bot's next turn (a
 * `notification-digest` item on a personal bot's chat). Unlike the chips
 * above, the item carries its rows; the card beside the chip shows them.
 */
function NotificationDigestBadge() {
  return (
    <TooltipWrapper
      label="Your notifications, for the bot's next turn."
      side="top"
      sideOffset={6}
      align={undefined}
    >
      <Badge variant="muted" data-testid="queued-notification-digest-badge">
        <Bell aria-hidden />
        Notifications
      </Badge>
    </TooltipWrapper>
  );
}

type CancelOnlyKind =
  | "shell"
  | "port-forward"
  | "conversation-message"
  | "task-checkin"
  | "task-overdue"
  | "memory-curation"
  | "notification-digest"
  | "sign-in-park";

const CANCEL_COPY: Record<
  CancelOnlyKind,
  { readonly ariaLabel: string; readonly tooltip: string }
> = {
  shell: {
    ariaLabel: "Cancel queued command output",
    tooltip: "Skip this delivery — later output still arrives",
  },
  "port-forward": {
    ariaLabel: "Dismiss port forward notice",
    tooltip:
      "Dismiss this notice — the agent won't be told about the interruption",
  },
  "conversation-message": {
    ariaLabel: "Dismiss conversation message",
    tooltip:
      "Dismiss this message — the bot won't see it, and its request stays open",
  },
  "task-checkin": {
    ariaLabel: "Dismiss task check-in",
    tooltip:
      "Dismiss this check-in — the bot won't see it; the next one covers what it would have",
  },
  "task-overdue": {
    ariaLabel: "Dismiss overdue notice",
    tooltip: "Dismiss this notice — the bot won't see it",
  },
  "memory-curation": {
    ariaLabel: "Dismiss memory notice",
    tooltip:
      "Dismiss this notice — the bot won't be asked to tidy common memory",
  },
  "notification-digest": {
    ariaLabel: "Dismiss notification digest",
    tooltip: "Dismiss this digest — the bot won't see these notifications",
  },
  "sign-in-park": {
    ariaLabel: "Cancel agent message waiting for sign-in",
    tooltip: "Cancel this message — it won't run when you sign back in",
  },
};

/**
 * Which cancel-only toolbar a row offers. A prompt row reaches it only while
 * held for a provider sign-in (`queuedMessageRowChrome`).
 */
function cancelOnlyKind(item: OpenChatQueuedItem): CancelOnlyKind {
  switch (item.kind) {
    case "port-forward":
    case "conversation-message":
    case "task-checkin":
    case "task-overdue":
    case "memory-curation":
    case "notification-digest":
      return item.kind;
    case "prompt":
      return "sign-in-park";
    case "managed-command":
      return "shell";
  }
}

/**
 * The only affordance a host-authored row, or an agent prompt held for a
 * sign-in, offers. For a shell, cancelling is not destructive to the
 * underlying output: the host leaves the delivery cursor where it is, so the
 * next output from that command re-queues a fresh digest. For a forward or a
 * held prompt it IS final - the notice is raised once, so dismissing it means
 * the agent is not told, and a cancelled prompt never runs - and the copy says
 * which.
 */
function ManagedCommandCancelButton(props: {
  readonly kind: CancelOnlyKind;
  readonly onCancel: () => void;
}) {
  const { ariaLabel, tooltip } = CANCEL_COPY[props.kind];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex shrink-0">
          <Button
            type="button"
            size="icon-xs"
            variant="muted"
            className="shrink-0"
            aria-label={ariaLabel}
            onClick={props.onCancel}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent sideOffset={6}>{tooltip}</TooltipContent>
    </Tooltip>
  );
}

function QueuedMessageFloatingChrome(props: {
  readonly children: ReactNode;
  readonly framed: boolean;
}): ReactNode {
  return (
    <div
      className={cn(
        // `max-w-full`: never wider than the row's text box, so a narrow pane
        // ellipsizes the status pill rather than pushing it out of the row.
        "sticky top-0 z-10 float-right ml-2 flex max-w-full shrink-0 items-center",
        // `gap-1` rather than `gap-0.5`: the buttons are `size-6`, which is
        // 22.5px at this root, so 3.75px between them puts their centres
        // 26.25px apart and the undersized-target spacing exception is not
        // decided by a third of a pixel.
        //
        // `-my-0.5` pays for `p-0.5` out of the row's own padding: the frame's
        // border box is 28.25px and its MARGIN box is what the float
        // contributes to the message column, so cancelling 1.875px a side
        // brings it to 24.5px, inside the row's 26.25px budget. The frame
        // keeps its padding, which is what holds the buttons off its border.
        props.framed
          ? "-my-0.5 gap-1 rounded-md border border-border/60 bg-background/70 p-0.5 shadow-lg supports-backdrop-filter:bg-background/60"
          : null,
      )}
      data-testid="queued-message-row-toolbar"
    >
      {props.children}
    </div>
  );
}

function shouldShowDropIndicatorAfter(input: {
  readonly dropPreview: QueuedMessageDropPreview | null;
  readonly itemCount: number;
  readonly index: number;
}): boolean {
  return (
    input.dropPreview?.index === input.itemCount &&
    input.index === input.itemCount - 1
  );
}

/**
 * Which of the row's mutually exclusive toolbars is offered. A managed-command
 * row is system-owned like a received A2A row, but it gets its own
 * single-action toolbar (cancel only) rather than the prompt row's
 * edit/delete/steer trio.
 *
 * A received A2A row gets that same cancel-only toolbar in one state: paused
 * with the host's `signInParked` mark (`chat.subscribe@1.28`), held until its
 * provider is signed in again. It runs unattended once the sign-in returns,
 * and this control is the only place a person can stop it first. A host
 * below `1.28` never sends the mark, so its rows stay without one.
 *
 * Only a user-owned safe-point steer the agent has yet to take can be
 * un-staged: an interrupt_restart steer has already torn the turn
 * down, and received-agent rows are system-owned. The host re-checks and rejects
 * if the harness began folding the steer in between render and click.
 */
function queuedMessageRowChrome(
  input: QueuedMessageRowChromeInput,
): QueuedMessageRowChrome {
  const { promptItem, readOnly, canAct, isLocked } = input;
  const userOwned = promptItem !== null && !input.receivedAgentResponse;
  const canCancelOnly = !readOnly && canAct && !isLocked;
  return {
    showOwnerActions: userOwned && !readOnly && !isLocked,
    showManagedCommandCancel: promptItem === null && canCancelOnly,
    showSignInParkCancel:
      canCancelOnly && heldForSignIn(promptItem, input.receivedAgentResponse),
    canAbortSteer:
      userOwned &&
      !readOnly &&
      canAct &&
      // An abort already on the wire is not offered again: the host would
      // answer the repeat against a row the first one has since changed.
      !input.mutationInFlight &&
      promptItem.status === "steer_requested" &&
      promptItem.steerRequest?.mode === "safe_point",
  };
}

function heldForSignIn(
  promptItem: OpenChatQueuedPromptItem | null,
  receivedAgentResponse: boolean,
): boolean {
  return (
    promptItem !== null &&
    receivedAgentResponse &&
    promptItem.signInParked === true &&
    promptItem.status === "paused"
  );
}

/**
 * Whether the row's own controls are withheld. One unanswered mutation locks
 * it exactly as a host-side steer does: until its ack (or a reconnect) settles
 * it, a second click could only send a second frame against a state this client
 * has not seen yet.
 */
function queuedMessageRowLocked(
  item: OpenChatQueuedItem,
  inFlight: QueueItemInFlight | null,
): boolean {
  return (
    isOptimisticQueuedItem(item) ||
    item.status === "steering" ||
    item.status === "injected" ||
    item.status === "steer_requested" ||
    inFlight !== null
  );
}

function queuedMessageRowActionState(
  input: QueuedMessageRowActionStateInput,
): QueuedMessageRowActionState {
  const isOptimistic = isOptimisticQueuedItem(input.item);
  const isSteering = input.item.status === "steering";
  const isTransient = isSteering || input.item.status === "injected";
  const isLocked = queuedMessageRowLocked(input.item, input.inFlight);
  return {
    canReorder:
      input.canReorder && input.canAct && !input.readOnly && !isLocked,
    isSteering,
    isTransient,
    isLocked,
    actionsDisabled: !input.canAct || input.readOnly || isLocked,
    steerNowDisabled:
      !input.canAct ||
      input.readOnly ||
      input.queueStatus === "paused" ||
      input.activeTurnStatus !== "running" ||
      isOptimistic ||
      input.item.status === "paused" ||
      isTransient ||
      input.hasSteerRestartPending,
  };
}

/**
 * The row's status pill: one of three words, for every kind of row.
 *
 * - "Steer": goes, or is going, into the running turn - aimed at it, a steer
 *   the host has requested, one being handed to the agent, or one in the
 *   conversation that the agent has yet to pick up.
 * - "Queued": runs when the running turn ends - a steer that missed the turn
 *   it was aimed at, and a row the host is taking out to start, included.
 * - "Paused": runs only once the queue is resumed.
 *
 * The stage a word covers is the pill's tooltip (`queuedMessageStatusTooltip`).
 * A request of this device's own that the host has not answered is a mark
 * beside the word (`queuedMessageLocalMark`), never a word of its own.
 */
export const QUEUED_MESSAGE_STEER_LABEL = "Steer";
export const QUEUED_MESSAGE_QUEUED_LABEL = "Queued";
export const QUEUED_MESSAGE_PAUSED_LABEL = "Paused";

type QueuedMessageStatusLabel =
  | typeof QUEUED_MESSAGE_STEER_LABEL
  | typeof QUEUED_MESSAGE_QUEUED_LABEL
  | typeof QUEUED_MESSAGE_PAUSED_LABEL;

function queuedMessageStatusLabel(
  item: OpenChatQueuedItem,
): QueuedMessageStatusLabel {
  if (isDrainingQueueItem(item)) return QUEUED_MESSAGE_QUEUED_LABEL;
  if (item.status === "paused") return QUEUED_MESSAGE_PAUSED_LABEL;
  if (
    item.delivery === "same_turn" ||
    item.status === "steer_requested" ||
    item.status === "steering" ||
    item.status === "injected"
  ) {
    return QUEUED_MESSAGE_STEER_LABEL;
  }
  return QUEUED_MESSAGE_QUEUED_LABEL;
}

/**
 * This device's own request on the row that the host has not answered yet: a
 * send, or an edit, steer or cancel (`in_flight`), or a send still unanswered
 * past the display deadline (`unconfirmed`). Neither claims the host has it.
 */
type QueuedMessageLocalMark = "in_flight" | "unconfirmed";

function queuedMessageLocalMark(
  item: OpenChatQueuedItem,
  local: {
    readonly inFlight: QueueItemInFlight | null;
    readonly deliveryUnconfirmed: boolean;
  },
): QueuedMessageLocalMark | null {
  if (isDrainingQueueItem(item)) return null;
  if (isOptimisticQueuedItem(item)) {
    return local.deliveryUnconfirmed ? "unconfirmed" : "in_flight";
  }
  return local.inFlight === null ? null : "in_flight";
}

/**
 * The stage the pill's word covers, and when the row reached it.
 *
 * A host-confirmed stage is dated from the host's own item (`createdAt`, or the
 * steer request's `requestedAt`). A local stage is dated from this client's
 * dispatch and SAYS it is local, so a time on an unconfirmed row can never be
 * read as the moment the host accepted it.
 */
function queuedMessageStatusTooltip(
  item: OpenChatQueuedItem,
  input: {
    readonly inFlight: QueueItemInFlight | null;
    readonly pausedAfterErrorTooltip: string | null;
  },
): string | null {
  if (isDrainingQueueItem(item)) {
    return "The host has taken this prompt out of the queue to start it.";
  }
  // Ahead of the paused reason, to match the spinner beside the pill.
  if (input.inFlight !== null && !isOptimisticQueuedItem(item)) {
    return "Sent from this device. Waiting for the host to answer.";
  }
  if (item.status === "paused") return input.pausedAfterErrorTooltip;
  if (item.status === "steering") return "Being handed to the agent now.";
  if (item.kind !== "prompt") {
    return item.delivery === "same_turn" ? "Goes into the running turn." : null;
  }
  if (isOptimisticQueuedItem(item)) {
    return `Sent from this device at ${formatClockTime(item.createdAt)}. The host has not confirmed it yet.`;
  }
  if (item.status === "steer_requested" && item.steerRequest !== null) {
    const requestedAt = formatClockTime(item.steerRequest.requestedAt);
    return item.steerRequest.mode === "interrupt_restart"
      ? `The running turn restarts to take this message. Requested at ${requestedAt}.`
      : `Waiting for the agent to take it. Requested at ${requestedAt}.`;
  }
  if (item.status === "injected") {
    return "In the conversation. Waiting for the agent to pick it up.";
  }
  if (item.status === "fallback") {
    return "Missed the turn it was aimed at, so it waits for the next one.";
  }
  if (item.delivery === "same_turn") {
    return "Goes into the running turn when the agent can take it.";
  }
  return `Queued on the host at ${formatClockTime(item.createdAt)}.`;
}

function QueuedMessageStatusBadge(props: {
  readonly label: QueuedMessageStatusLabel;
  /** The reason behind the label, on hover and focus; `null` for none. */
  readonly tooltip: string | null;
  readonly pulsing: boolean;
  readonly localMark: QueuedMessageLocalMark | null;
  readonly embedded: boolean;
}) {
  // `TooltipWrapper` degrades to a plain Slot on a `null` label, so the badge
  // is the same element with or without a reason.
  return (
    <TooltipWrapper
      label={props.tooltip}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span
        data-testid="queued-message-status-badge"
        // Focusable only when there is a reason to reveal, so keyboard users
        // reach the tooltip without every pill becoming a tab stop.
        tabIndex={props.tooltip === null ? undefined : 0}
        className={cn(
          // `min-w-0` with the label's `truncate`: in a pane narrow enough
          // (a 239px pane leaves the row about 117px) the pill ellipsizes
          // inside the row instead of running past its edge (#2441).
          "inline-flex min-w-0 items-center gap-1 rounded-sm px-1.5 py-0.5 text-ui-xs font-medium text-muted-foreground",
          props.embedded ? null : "border border-border/60 bg-background/70",
        )}
      >
        {props.pulsing ? (
          <LivePulse
            size="xs"
            tone="active"
            running
            ariaLabel={`${props.label} queued message`}
            className={undefined}
          />
        ) : null}
        <span className="min-w-0 truncate">{props.label}</span>
        <QueuedMessageLocalMarkIcon mark={props.localMark} />
      </span>
    </TooltipWrapper>
  );
}

function QueuedMessageLocalMarkIcon(props: {
  readonly mark: QueuedMessageLocalMark | null;
}) {
  if (props.mark === "in_flight") {
    return (
      <AgentSpinningDots
        className={undefined}
        testId="queued-message-in-flight-mark"
        variant={undefined}
      />
    );
  }
  if (props.mark === "unconfirmed") {
    return (
      <TriangleAlert
        aria-label="Delivery not confirmed"
        role="img"
        data-testid="queued-message-unconfirmed-mark"
        className="size-3 shrink-0 text-warning-foreground"
      />
    );
  }
  return null;
}

/**
 * Trailing marker for a received A2A response in the queue. It replaces the
 * edit/delete/steer actions a user-typed row carries, making clear the row is
 * read-only (reorder only) and naming the agent it came from.
 */
function ReceivedAgentBadge(props: {
  readonly sender: Extract<
    OpenChatQueuedPromptItem["sender"],
    { type: "agent" }
  >;
}) {
  const name =
    props.sender.displayName !== null && props.sender.displayName.length > 0
      ? props.sender.displayName
      : `${props.sender.agentId.slice(0, 8)}…`;
  return (
    <TooltipWrapper
      label={`Response received from ${name}`}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span
        className="inline-flex min-w-0 items-center gap-1 rounded-sm border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-ui-xs font-medium text-primary"
        data-testid="queued-message-sender-badge"
      >
        <Inbox className="size-3 shrink-0" aria-hidden />
        <span className="min-w-0 max-w-[8rem] truncate">{name}</span>
      </span>
    </TooltipWrapper>
  );
}

/**
 * `null` when the host refuses to edit the row: a message from an external
 * conversation (`QUEUE_ITEM_EXTERNAL_OWNED`). Moving a same-turn row to the
 * composer is a cancel, not an edit, and stays.
 */
function queuedMessageEditActionCopy(
  item: OpenChatQueuedItem,
): QueuedMessageEditActionCopy | null {
  if (item.kind === "prompt" && item.delivery === "same_turn") {
    return {
      label: "Move queued message to composer",
      title:
        "Removes this follow-up from the queue and loads it into the composer",
    };
  }
  if (item.kind === "prompt" && item.message.kind === "external") return null;
  return {
    label: "Edit queued message",
    title: "Edit queued message",
  };
}

function QueuedMessageDragHandle({
  visible,
  disabled,
  setHandleElement,
  listeners,
}: {
  readonly visible: boolean;
  readonly disabled: boolean;
  readonly setHandleElement: (element: HTMLElement | null) => void;
  readonly listeners: DraggableSyntheticListeners;
}) {
  if (!visible) return null;
  if (disabled) {
    return (
      <span
        aria-hidden
        data-testid="queued-message-drag-handle"
        data-disabled="true"
        className="inline-flex size-6 shrink-0 self-start cursor-not-allowed items-center justify-center rounded-sm text-muted-foreground/40"
      >
        <GripVertical className="size-3.5" />
      </span>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* AX7, one surface over. dnd-kit's `attributes` were spread here, and
            they advertise a keyboard gesture this surface does not implement:
            `aria-roledescription="sortable"` plus an `aria-describedby`
            pointing at "press the space bar to lift". `useSensors` registers
            `PointerSensor` ONLY, so space and the arrow keys did nothing, on a
            control that was in the tab order and named itself as draggable.

            Registering `KeyboardSensor` was the other resolution and it is not
            available here - not without redesigning the reorder hook. A
            keyboard drag carries no `pointerCoordinates`, so
            `queued-message-reorder-dnd.ts` resolves NO drop preview (its own
            doc comment says exactly this), and `handleDragEnd` calls
            `onReorder` only when a preview exists. Adding the sensor would turn
            a false advertisement into a lift-move-drop that silently reorders
            nothing, which is worse. Making that work means an index-based
            preview path for keyboard drags, replacing the pointer-midline
            math - a change to that hook's core, not to this handle.

            So: pointer listeners only, out of the accessibility tree and out of
            the tab order, which is what the `disabled` branch above already
            does. Nothing is taken away - there is no keyboard reorder path on
            this surface today either, and this stops claiming one. That gap is
            real and is reported separately; it is a product decision, not an
            attribute. */}
        <span
          ref={setHandleElement}
          {...listeners}
          aria-hidden
          className={cn(
            "inline-flex size-6 shrink-0 self-start cursor-grab items-center justify-center rounded-sm text-muted-foreground transition-colors",
            "hover:bg-muted hover:text-foreground active:cursor-grabbing",
          )}
          data-testid="queued-message-drag-handle"
        >
          <GripVertical className="size-3.5" />
        </span>
      </TooltipTrigger>
      <TooltipContent sideOffset={6}>Drag to reorder</TooltipContent>
    </Tooltip>
  );
}

function QueuedMessageDropIndicator(props: {
  readonly visible: boolean;
  readonly edge: "top" | "bottom";
}) {
  if (!props.visible) return null;
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute right-2 left-2 z-20",
        props.edge === "top" ? "top-0" : "bottom-0",
      )}
    >
      <DropLine
        orientation="horizontal"
        glow
        className="w-full"
        testId="queued-message-drop-indicator"
      />
    </span>
  );
}

/**
 * Un-stage affordance for a steer still "Waiting for steer". It replaces the
 * full edit/delete/steer toolbar (hidden once a row is steer-locked) with a
 * single revert control that returns the prompt to the queue as a plain pending
 * item.
 */
function QueuedMessageAbortSteerButton(props: {
  readonly onAbortSteer: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex shrink-0">
          <Button
            type="button"
            size="icon-xs"
            variant="muted"
            className="shrink-0"
            aria-label="Cancel steer"
            onClick={props.onAbortSteer}
          >
            <Undo2 className="size-3.5" />
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent sideOffset={6}>
        Cancel steer — return to queue
      </TooltipContent>
    </Tooltip>
  );
}

function QueuedMessageRowActions(props: {
  readonly actionsDisabled: boolean;
  readonly steerNowDisabled: boolean;
  readonly editCopy: QueuedMessageEditActionCopy | null;
  readonly onEdit: () => void;
  readonly onCancel: () => void;
  readonly onSteerNow: () => void;
}) {
  // A chat that takes no person's message keeps Delete, not Edit or Steer.
  const messageInput = use(QueueMessageInputContext);
  return (
    <div className="ml-auto flex shrink-0 items-center justify-end gap-0.5">
      <span className="flex shrink-0 items-center gap-0.5">
        {messageInput && props.editCopy !== null ? (
          <TooltipWrapper
            label={props.editCopy.title}
            side="top"
            sideOffset={6}
            align={undefined}
          >
            <Button
              type="button"
              size="icon-xs"
              variant="muted"
              className="shrink-0"
              disabled={props.actionsDisabled}
              aria-label={props.editCopy.label}
              onClick={props.onEdit}
            >
              <Pencil className="size-3.5" />
            </Button>
          </TooltipWrapper>
        ) : null}
        <TooltipWrapper
          label="Delete queued message"
          side="top"
          sideOffset={6}
          align={undefined}
        >
          <Button
            type="button"
            size="icon-xs"
            variant="muted"
            className="shrink-0"
            disabled={props.actionsDisabled}
            aria-label="Delete queued message"
            onClick={props.onCancel}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </TooltipWrapper>
      </span>
      {messageInput ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex shrink-0">
              <Button
                type="button"
                size="icon-xs"
                variant="muted"
                className="shrink-0"
                disabled={props.steerNowDisabled}
                aria-label="Steer queued message now"
                onClick={props.onSteerNow}
              >
                <SendHorizontal className="size-3.5" />
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent sideOffset={6}>
            Steer queued message now
          </TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
}

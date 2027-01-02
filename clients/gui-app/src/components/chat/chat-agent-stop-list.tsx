import { useDraggable } from "@dnd-kit/core";
import {
  useCallback,
  useId,
  useMemo,
  type MouseEvent,
  type ReactNode,
} from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { StatusGlyph } from "@/components/notifications/status-glyph";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { AgentStopButton } from "@/components/chat/agent-stop-button";
import {
  CHAT_DOCK_PANEL_LIST,
  CHAT_DOCK_PANEL_ROW,
  CHAT_DOCK_PANEL_ROW_CONTENT,
  CHAT_DOCK_PANEL_ROW_TEXT,
} from "@/components/chat/chat-dock-panel-row";
import {
  ACTIVE_AGENT_DND_TYPE,
  getActiveAgentDragId,
  type EpicCanvasActiveAgentDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { useDragSourceDisabled } from "@/components/epic-canvas/dnd/use-drag-source-disabled";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import { useOpenAgentTile } from "@/hooks/agent/use-open-agent-tile";
import { useChatDockSectionAttached } from "@/components/chat/chat-dock-compact-context";
import { keepStopsClearOfChip } from "@/components/chat/chat-dock-stop-column";
import { cn } from "@/lib/utils";

function ActivityDot(props: {
  readonly activity: AgentRow["activity"];
  readonly agentId: string;
}) {
  if (props.activity === "turn") {
    return (
      <AgentSpinningDots
        className="shrink-0"
        testId={undefined}
        variant={undefined}
        tone="muted"
      />
    );
  }
  if (props.activity === "background") {
    return (
      <StatusGlyph
        status="background"
        className="size-3.5"
        testId={`active-agent-background-activity-${props.agentId}`}
        label={null}
      />
    );
  }
  return (
    <span
      aria-hidden
      className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40"
    />
  );
}

/**
 * On-hover reveal wrapper for a row's stop button, mirroring the per-file Undo
 * affordance in the accumulated-changes panel: the button stays mounted (so
 * keyboard focus still reaches it) but is invisible until the row is hovered or
 * a descendant gains focus.
 */
function StopAffordance(props: { readonly children: ReactNode }) {
  return (
    <span className="inline-flex opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
      {props.children}
    </span>
  );
}

/**
 * One openable active-agent row. Its self-describing payload keeps the same
 * pane, empty-canvas, and header-tab behavior as the navigator while preserving
 * the agent's tab-bound host instead of consulting the app's active device.
 *
 * The drag id is occurrence-scoped because this is another rendering of a node
 * that is usually mounted in the sidebar at the same time. The trailing stop
 * action stays outside the drag/open button so stopping never starts a drag or
 * opens the tile.
 */
function AgentStopRow(props: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly agent: AgentRow;
  readonly self: boolean;
  readonly onOpen: (
    agent: AgentRow,
    event: MouseEvent<HTMLButtonElement>,
  ) => void;
}) {
  const { epicId, viewTabId, agent, self, onOpen } = props;
  const occurrenceId = useId();
  const dragData = useMemo<EpicCanvasActiveAgentDragData>(
    () => ({
      kind: ACTIVE_AGENT_DND_TYPE,
      epicId,
      viewTabId,
      agent: {
        id: agent.id,
        type: "chat",
        name: agent.title,
        hostId: agent.hostId,
      },
    }),
    [agent.hostId, agent.id, agent.title, epicId, viewTabId],
  );
  const dragDisabled = useDragSourceDisabled();
  const {
    attributes,
    listeners,
    setNodeRef: dragRef,
    isDragging,
  } = useDraggable({
    id: getActiveAgentDragId(occurrenceId),
    disabled: dragDisabled,
    data: dragData,
  });
  const openAgent = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => onOpen(agent, event),
    [agent, onOpen],
  );
  // No grab affordance where the gesture is gone: the row is a plain button.
  const grabCursor = isDragging ? "cursor-grabbing" : "cursor-grab";
  const cursorClass = dragDisabled ? null : grabCursor;

  return (
    <li
      className={cn(
        "group",
        CHAT_DOCK_PANEL_ROW,
        "pr-[calc(0.5rem+var(--worker-stop-inset,0px))] has-[>button:focus-visible]:ring-1 has-[>button:focus-visible]:ring-ring",
        self ? "bg-foreground/8" : "pl-5 hover:bg-foreground/5",
        isDragging && "opacity-60",
      )}
    >
      <TooltipWrapper
        label={`Open ${agent.title}`}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <button
          ref={dragRef}
          {...attributes}
          {...listeners}
          type="button"
          aria-label={`Open ${agent.title}`}
          onClick={openAgent}
          className={cn(
            CHAT_DOCK_PANEL_ROW_CONTENT,
            "mr-2 rounded-md focus-visible:outline-none pointer-coarse:mr-6",
            cursorClass,
          )}
        >
          <ActivityDot activity={agent.activity} agentId={agent.id} />
          <TaskChatMark
            chat={{
              chatId: agent.id,
              ownerUserId: null,
              hostId: agent.hostId,
            }}
            className="size-3.5"
            mascotSize={14}
            fallback={null}
          />
          <span
            className={cn(
              "block min-w-0 flex-1 truncate text-foreground/85",
              CHAT_DOCK_PANEL_ROW_TEXT,
              self && "font-medium",
            )}
          >
            {agent.title}
          </span>
        </button>
      </TooltipWrapper>
      {self ? (
        // The current agent's "Stop all" stays visible - it is the primary
        // action and keeps the parent row from looking stop-less.
        <AgentStopButton
          epicId={epicId}
          agentId={agent.id}
          hostId={agent.hostId}
          label="Stop all"
          iconOnly
          scope={null}
          testId="agent-stop-all"
        />
      ) : (
        <StopAffordance>
          <AgentStopButton
            epicId={epicId}
            agentId={agent.id}
            hostId={agent.hostId}
            label="Stop"
            iconOnly
            scope={null}
            testId={undefined}
          />
        </StopAffordance>
      )}
    </li>
  );
}

/**
 * The Workers panel's rows. The current agent is the topmost row; its
 * active descendants follow, indented, each individually stoppable.
 *
 * Every row carries a trailing icon-only stop occupying the same slot, so the
 * titles truncate at the same column regardless of which stops are visible.
 */
export function AgentStopList(props: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly self: AgentRow;
  readonly descendants: ReadonlyArray<AgentRow>;
}) {
  const attached = useChatDockSectionAttached("activeAgents");
  const openAgentTile = useOpenAgentTile(props.viewTabId);
  const openAgent = useCallback(
    (agent: AgentRow, event: MouseEvent<HTMLButtonElement>) => {
      openAgentTile(agent, event, null);
    },
    [openAgentTile],
  );
  return (
    <ul
      ref={attached ? keepStopsClearOfChip : undefined}
      className={cn("m-0 list-none", CHAT_DOCK_PANEL_LIST)}
    >
      <AgentStopRow
        epicId={props.epicId}
        viewTabId={props.viewTabId}
        agent={props.self}
        self
        onOpen={openAgent}
      />
      {props.descendants.map((agent) => (
        <AgentStopRow
          key={agent.id}
          epicId={props.epicId}
          viewTabId={props.viewTabId}
          agent={agent}
          self={false}
          onOpen={openAgent}
        />
      ))}
    </ul>
  );
}

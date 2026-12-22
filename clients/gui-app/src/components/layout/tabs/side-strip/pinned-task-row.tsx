import {
  useCallback,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import type { DraggableSyntheticListeners } from "@dnd-kit/core";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Pin } from "lucide-react";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { useUnreadReply } from "@/components/notifications/notification-indicator-context";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { TaskTypeMenu } from "@/components/task-bots/task-type-menu";
import { useEpicPinLocalHomeSupported } from "@/hooks/epic/use-epic-pin-local-home-support";
import { usePendingSetPinnedEpicIds } from "@/hooks/epic/use-epic-set-pinned-mutation";
import { useTaskLabelColors } from "@/hooks/organization/organization-context";
import { openEpicFromList } from "@/lib/commands/actions/open-epic-from-list";
import { cn } from "@/lib/utils";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { SideTabLiveAgents } from "./agent-meter";
import { TaskHoverCard } from "./task-hover-card";
import type { TaskListGroupInput } from "./task-list-grouping";
import { TaskListRow } from "./task-list-row";
import type { TaskFailures } from "./task-failures";

const NO_LIVE_AGENTS: SideTabLiveAgents = {
  turn: 0,
  background: 0,
  coverage: "covered",
};

/** A closed pin's card, the same whatever the row's failure reading. */
function cardOf(card: ReactNode): () => ReactNode {
  return () => card;
}

function drawNotFailed(
  draw: (failed: TaskFailures | null) => ReactNode,
): ReactNode {
  return draw(null);
}

/** Sortable drag wiring for a cloud pinned row; `null` for a local pin. */
export interface PinnedRowDragSlot {
  readonly listeners: DraggableSyntheticListeners;
  readonly setNodeRef: (node: HTMLElement | null) => void;
  readonly transform: string | undefined;
  readonly transition: string | undefined;
  readonly isDragging: boolean;
}

export interface ClosedPinnedUnpinInput {
  readonly epicId: string;
  readonly title: string;
  readonly isLocalHome: boolean;
  readonly dispatchHostId: string | null;
}

export interface PinnedTaskRowProps {
  readonly task: ListTaskLight;
  readonly row: TaskListGroupInput;
  /** The computer that serves the list, for a closed task's hover card read. */
  readonly listHostId: string | null;
  /** The peer that answered `epic.listPinned`, for Unpin and local-home reads. */
  readonly answeringPeerId: string | null;
  readonly peopleMark: boolean;
  readonly environmentName: string | null;
  readonly anyDragging: boolean;
  readonly dragSlot: PinnedRowDragSlot | null;
  readonly onUnpin: (input: ClosedPinnedUnpinInput) => void;
}

/**
 * A cloud pinned task that is not open as a lone tab, wired into Pinned's
 * sortable list. Takes `useSortable`'s `listeners` and ref, not `attributes`
 * (pointer-only reorder, no keyboard drag advertised).
 */
export function SortablePinnedTaskRow(
  props: Omit<PinnedTaskRowProps, "dragSlot"> & {
    readonly dragDisabled: boolean;
  },
): ReactNode {
  const { dragDisabled, ...rowProps } = props;
  const { listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: rowProps.row.id, disabled: dragDisabled });
  return (
    <PinnedTaskRow
      {...rowProps}
      dragSlot={{
        listeners,
        setNodeRef,
        transform: CSS.Transform.toString(transform),
        transition: transition ?? undefined,
        isDragging,
      }}
    />
  );
}

/**
 * A row in the task list's Pinned block for a task that is not open as a lone
 * tab here (either closed, or open only inside a split pair). Painted with
 * `TaskListRow` without live marks, Alt-digit badge or close cross. Its name
 * is bold as the split's row is, from the task's unread reply the strip reads
 * for every open task; a closed task's is not read, so it stays regular.
 */
export function PinnedTaskRow(props: PinnedTaskRowProps): ReactNode {
  const { task, row, dragSlot } = props;
  const unread = useUnreadReply({ epicId: row.id }, null);
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const colors = useTaskLabelColors(row.id);
  const [menuOpen, setMenuOpen] = useState(false);
  const stripDragging = useEpicDndStore(
    (state) => state.activeHeaderTab !== null || state.activeSource !== null,
  );
  const onOpen = useCallback(() => {
    openEpicFromList(navigate, row.id, pathname, {
      title: row.title,
      source: "direct_ui",
    });
  }, [navigate, pathname, row.id, row.title]);
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      onOpen();
    },
    [onOpen],
  );
  const isLocalHome = task.home === "local";
  const hasDragStyle =
    dragSlot !== null &&
    (dragSlot.transform !== undefined || dragSlot.transition !== undefined);
  return (
    <div
      ref={dragSlot?.setNodeRef}
      style={
        hasDragStyle
          ? { transform: dragSlot.transform, transition: dragSlot.transition }
          : undefined
      }
      className={cn(
        "relative flex flex-col",
        dragSlot?.isDragging && "z-10 opacity-75",
      )}
    >
      <ContextMenu modal={false} onOpenChange={setMenuOpen}>
        <ContextMenuTrigger
          asChild
          onMouseDownCapture={swallowWhile(menuOpen)}
          onClickCapture={swallowWhile(menuOpen)}
        >
          <div className="contents">
            <TaskListRow
              frame={{
                ...(dragSlot?.listeners ?? {}),
                role: "button",
                tabIndex: 0,
                "data-testid": `pinned-task-row-${row.id}`,
                "data-task-list-row-focus-id": `closed:${row.id}`,
                onClick: onOpen,
                onKeyDown,
                className: "cursor-pointer [-webkit-app-region:no-drag]",
              }}
              shell={{}}
              row={row}
              title={row.title}
              selected={false}
              pinned
              draft={false}
              unread={unread}
              peopleMark={props.peopleMark}
              needsYouCount={0}
              agents={NO_LIVE_AGENTS}
              withFailed={drawNotFailed}
              panelExpanded={false}
              onTogglePanel={null}
              idleLine={null}
              leaderBadge={null}
              close={null}
              colors={colors}
              session={null}
              dropIndicator={null}
              pairPreview={null}
              dragSource={false}
              lifted={dragSlot?.isDragging ?? false}
              card={cardOf(
                <TaskHoverCard
                  task={{
                    id: row.id,
                    title: row.title,
                    onOpen,
                    servingHostId: isLocalHome
                      ? (props.answeringPeerId ?? props.listHostId)
                      : props.listHostId,
                    tabId: null,
                    factoryBadge:
                      row.kind === "factory" ? { color: row.badgeColor } : null,
                    environmentName: props.environmentName,
                    close: null,
                    // A closed pin's row draws no pings, so its card says none.
                    counts: null,
                  }}
                />,
              )}
              cardEnabled={!stripDragging && !props.anyDragging}
            />
          </div>
        </ContextMenuTrigger>
        <PinnedTaskUnpinMenu
          epicId={row.id}
          taskType={row.taskType}
          title={row.title}
          isLocalHome={isLocalHome}
          answeringPeerId={props.answeringPeerId}
          onUnpin={props.onUnpin}
        />
      </ContextMenu>
    </div>
  );
}

function PinnedTaskUnpinMenu(props: {
  readonly epicId: string;
  readonly taskType: "epic" | "phase";
  readonly title: string;
  readonly isLocalHome: boolean;
  readonly answeringPeerId: string | null;
  readonly onUnpin: (input: ClosedPinnedUnpinInput) => void;
}): ReactNode {
  const { epicId, taskType, title, isLocalHome, onUnpin } = props;
  const pendingPinIds = usePendingSetPinnedEpicIds();
  const poolConfigured = readProcessHostRpcTierPlan().pool !== null;
  const dispatchHostId =
    isLocalHome || poolConfigured ? props.answeringPeerId : null;
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const localHomePinSupported = useEpicPinLocalHomeSupported(dispatchHostId);
  const unavailableReason = unpinUnavailableReason({
    isLocalHome,
    localHomePinSupported,
    cloudAuthorized,
  });
  const unavailable = unavailableReason !== null;
  const isPending = pendingPinIds.has(epicId);
  const showTypeMenu = !isLocalHome && taskType === "epic";
  return (
    <ContextMenuContent
      className="max-w-(--radix-popper-available-width)"
      onCloseAutoFocus={(event) => event.preventDefault()}
    >
      {showTypeMenu ? (
        <>
          <TaskTypeMenu taskId={epicId} dropdown={false} />
          <ContextMenuSeparator />
        </>
      ) : null}
      <ContextMenuItem
        disabled={isPending}
        aria-disabled={unavailable || undefined}
        data-testid={`pinned-row-unpin-${epicId}`}
        onSelect={(event) => {
          if (unavailable) {
            event.preventDefault();
            return;
          }
          onUnpin({
            epicId,
            title,
            isLocalHome,
            dispatchHostId,
          });
        }}
      >
        <Pin className="fill-current" />
        {unpinLabel(unavailableReason)}
        {!unavailable && isPending ? (
          <AgentSpinningDots
            className="ml-auto"
            testId={`pinned-row-unpin-spinner-${epicId}`}
            variant={undefined}
            tone="muted"
          />
        ) : null}
      </ContextMenuItem>
    </ContextMenuContent>
  );
}

type UnpinUnavailableReason = "local-home" | "unverified-session" | null;

function unpinUnavailableReason(input: {
  readonly isLocalHome: boolean;
  readonly localHomePinSupported: boolean;
  readonly cloudAuthorized: boolean;
}): UnpinUnavailableReason {
  if (input.isLocalHome) {
    return input.localHomePinSupported ? null : "local-home";
  }
  return input.cloudAuthorized ? null : "unverified-session";
}

function unpinLabel(reason: UnpinUnavailableReason): string {
  if (reason === "local-home") return "Pin \u2014 needs a newer host";
  if (reason === "unverified-session")
    return "Pin \u2014 sign-in not confirmed";
  return "Unpin";
}

function swallowWhile(active: boolean): (event: SyntheticEvent) => void {
  return (event) => {
    if (!active) return;
    event.preventDefault();
    event.stopPropagation();
  };
}

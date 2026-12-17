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
import { toast } from "sonner";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useEpicPinLocalHomeSupported } from "@/hooks/epic/use-epic-pin-local-home-support";
import {
  epicPinDispatchAdmitted,
  useEpicSetPinned,
  usePendingSetPinnedEpicIds,
} from "@/hooks/epic/use-epic-set-pinned-mutation";
import { useTaskLabelColors } from "@/hooks/organization/organization-context";
import { openEpicFromList } from "@/lib/commands/actions/open-epic-from-list";
import { useHostClient } from "@/lib/host";
import { cn } from "@/lib/utils";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { SideTabLiveAgents } from "./agent-meter";
import { TaskHoverCard } from "./task-hover-card";
import type { TaskListGroupInput } from "./task-list-grouping";
import { TaskListRow } from "./task-list-row";

const NO_LIVE_AGENTS: SideTabLiveAgents = {
  turn: 0,
  background: 0,
  coverage: "covered",
};

function drawNotFailed(draw: (failed: boolean) => ReactNode): ReactNode {
  return draw(false);
}

/** Sortable drag wiring for a cloud pinned row; `null` for a local pin. */
export interface PinnedRowDragSlot {
  readonly listeners: DraggableSyntheticListeners;
  readonly setNodeRef: (node: HTMLElement | null) => void;
  readonly transform: string | undefined;
  readonly transition: string | undefined;
  readonly isDragging: boolean;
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
}

/**
 * A cloud pinned task that is not open as a lone tab, wired into Pinned's
 * sortable list. Takes `useSortable`'s `listeners` and ref, not `attributes`
 * (pointer-only reorder, no keyboard drag advertised).
 */
export function SortablePinnedTaskRow(
  props: Omit<PinnedTaskRowProps, "dragSlot">,
): ReactNode {
  const { listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: props.row.id });
  return (
    <PinnedTaskRow
      {...props}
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
 * `TaskListRow` without live marks, Alt-digit badge or close cross.
 */
export function PinnedTaskRow(props: PinnedTaskRowProps): ReactNode {
  const { task, row, dragSlot } = props;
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
                onClick: onOpen,
                onKeyDown,
                className: "cursor-pointer [-webkit-app-region:no-drag]",
              }}
              shell={{}}
              row={row}
              title={row.title}
              selected={false}
              draft={false}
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
              card={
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
                  }}
                />
              }
              cardEnabled={!stripDragging && !props.anyDragging}
            />
          </div>
        </ContextMenuTrigger>
        <PinnedTaskUnpinMenu
          epicId={row.id}
          title={row.title}
          isLocalHome={isLocalHome}
          answeringPeerId={props.answeringPeerId}
        />
      </ContextMenu>
    </div>
  );
}

function PinnedTaskUnpinMenu(props: {
  readonly epicId: string;
  readonly title: string;
  readonly isLocalHome: boolean;
  readonly answeringPeerId: string | null;
}): ReactNode {
  const { epicId, title, isLocalHome } = props;
  const hostClient = useHostClient();
  const { mutate: setEpicPinned } = useEpicSetPinned();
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
  const onUnpin = (): void => {
    const variables = {
      epicId,
      pinned: false,
      isLocalHome,
      hostId: dispatchHostId,
    };
    if (!epicPinDispatchAdmitted(variables, hostClient.getActiveHostId())) {
      return;
    }
    setEpicPinned(variables, {
      onSuccess: () => {
        toast.success(`Unpinned “${title}”`, {
          action: {
            label: "Undo",
            onClick: () => {
              const undo = {
                epicId,
                pinned: true,
                isLocalHome,
                hostId: dispatchHostId,
              };
              if (
                !epicPinDispatchAdmitted(undo, hostClient.getActiveHostId())
              ) {
                return;
              }
              setEpicPinned(undo);
            },
          },
        });
      },
    });
  };
  return (
    <ContextMenuContent
      className="max-w-(--radix-popper-available-width)"
      onCloseAutoFocus={(event) => event.preventDefault()}
    >
      <ContextMenuItem
        disabled={isPending}
        aria-disabled={unavailable || undefined}
        data-testid={`pinned-row-unpin-${epicId}`}
        onSelect={(event) => {
          if (unavailable) {
            event.preventDefault();
            return;
          }
          onUnpin();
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

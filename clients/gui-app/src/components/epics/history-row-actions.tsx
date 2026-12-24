import type {
  KeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
} from "react";
import { MoreHorizontal, Pin, Tag, Trash2 } from "lucide-react";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";
import { historyItemIsOrganizable } from "@/components/epics/history-row-facts";
import {
  useHistoryRowPin,
  type HistoryRowRights,
} from "@/components/epics/use-history-row";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { WorktreePrPills } from "@/components/worktree/worktree-pr-metadata";
import { PrPillTabIndexContext } from "@/components/worktree/worktree-pr-metadata-model";
import {
  useOrganization,
  useOrganizationView,
} from "@/hooks/organization/organization-context";
import { cn } from "@/lib/utils";

/**
 * A row's actions, where its repository stands at rest. In the list's one Tab
 * stop, so none is a Tab stop itself: Right and Left reach them from the row.
 */
export function HistoryRowActions(props: {
  readonly item: HistoryItem;
  readonly rights: HistoryRowRights;
  readonly worktrees: readonly WorktreeHostEntryV12[];
  readonly isPinPending: boolean;
  readonly menuOpen: boolean;
  readonly onSetPinned: (epicId: string, pinned: boolean) => void;
  readonly onRequestDelete: (ids: ReadonlyArray<string>) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}): ReactNode {
  const { item, rights } = props;
  const title = historyItemDisplayTitle(item);
  const pin = useHistoryRowPin(item);
  const organization = useOrganization();
  const hasLabels =
    useOrganizationView((view) => view !== undefined, Object.is) &&
    historyItemIsOrganizable(item);
  return (
    <div
      role="toolbar"
      tabIndex={-1}
      aria-label={`Actions for ${title}`}
      data-history-row-actions=""
      onKeyDown={props.onKeyDown}
      className={cn(
        "pointer-events-auto flex shrink-0 items-center",
        !props.menuOpen &&
          "w-0 overflow-hidden opacity-0 group-hover/list-row:w-auto group-hover/list-row:overflow-visible group-hover/list-row:opacity-100 group-has-[:focus-visible]/list-row:w-auto group-has-[:focus-visible]/list-row:overflow-visible group-has-[:focus-visible]/list-row:opacity-100 has-data-[state=open]:w-auto has-data-[state=open]:overflow-visible has-data-[state=open]:opacity-100 pointer-coarse:w-auto pointer-coarse:overflow-visible pointer-coarse:opacity-100",
      )}
    >
      <span className="flex items-center @max-[700px]/history-list:hidden pointer-coarse:hidden">
        <PrPillTabIndexContext value={-1}>
          <WorktreePrPills
            worktrees={props.worktrees}
            detailOnHover
            maximumVisible={1}
            // The shared pill is shorter than a pointer target may be.
            className="me-1 *:h-6.5 *:min-w-6.5"
            testId={`task-history-prs-${item.epicId}`}
            openPrInApp={null}
          />
        </PrPillTabIndexContext>
        {item.taskType === "phase" ? null : (
          <RowAction
            label={pin.label}
            tooltip={item.isPinned ? "Unpin" : "Pin"}
            unavailable={pin.unavailable}
            testId="epics-list-row-pin"
            variant="muted"
            pressed={item.isPinned}
            busy={props.isPinPending}
            opensDialog={false}
            onPress={() => props.onSetPinned(item.epicId, !item.isPinned)}
          >
            <Pin className={cn(item.isPinned && "fill-current")} />
          </RowAction>
        )}
        {hasLabels ? (
          <RowAction
            label={`Labels of ${title}`}
            tooltip="Labels"
            unavailable={null}
            testId="epics-list-row-labels"
            variant="muted"
            pressed={undefined}
            busy={false}
            opensDialog
            onPress={() =>
              organization?.openDialog({
                kind: "labels",
                taskId: item.epicId,
                canEdit: rights.canEditTitle,
              })
            }
          >
            <Tag />
          </RowAction>
        ) : null}
        <RowAction
          label={
            rights.canDeleteItem ? `Delete ${title}` : `Cannot delete ${title}`
          }
          tooltip="Delete"
          unavailable={
            rights.canDeleteItem ? null : rights.deleteDisabledTooltip
          }
          testId={
            rights.canDeleteItem
              ? "epics-list-row-delete"
              : "epics-list-row-delete-disabled"
          }
          variant="muted-destructive"
          pressed={undefined}
          busy={false}
          opensDialog
          onPress={() => props.onRequestDelete([item.epicId])}
        >
          <Trash2 />
        </RowAction>
      </span>
      <Button
        type="button"
        variant="muted"
        size="icon-sm"
        tabIndex={-1}
        aria-label={`More actions for ${title}`}
        aria-haspopup="menu"
        aria-expanded={props.menuOpen}
        data-testid="epics-list-row-more"
        className="ms-2 @max-[700px]/history-list:ms-0 pointer-coarse:ms-0"
        onClick={openRowMenu}
      >
        <MoreHorizontal />
      </Button>
    </div>
  );
}

/** Opens the row's right-click menu from its button, so the two are one menu. */
function openRowMenu(event: ReactMouseEvent<HTMLButtonElement>): void {
  const { left, bottom } = event.currentTarget.getBoundingClientRect();
  event.currentTarget.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: left,
      clientY: bottom,
    }),
  );
}

function RowAction(props: {
  readonly label: string;
  readonly tooltip: string;
  /** Why the action is off, which its tooltip says; null while it is on. */
  readonly unavailable: string | null;
  readonly testId: string;
  readonly variant: "muted" | "muted-destructive";
  readonly pressed: boolean | undefined;
  readonly busy: boolean;
  readonly opensDialog: boolean;
  readonly onPress: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const off = props.unavailable !== null;
  const inert = off || props.busy;
  return (
    <TooltipWrapper
      label={props.unavailable ?? props.tooltip}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        type="button"
        variant={props.variant}
        size="icon-sm"
        tabIndex={-1}
        aria-label={props.label}
        aria-pressed={props.pressed}
        aria-haspopup={props.opensDialog ? "dialog" : undefined}
        // Not `disabled`, which would swallow the hover its reason needs and
        // drop the keyboard's place in the list while the press is saved.
        aria-disabled={inert || undefined}
        data-testid={props.testId}
        className={cn(
          off && "cursor-not-allowed opacity-40",
          props.busy && "opacity-50",
        )}
        onClick={inert ? undefined : props.onPress}
      >
        {props.children}
      </Button>
    </TooltipWrapper>
  );
}

import {
  memo,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Check, Paintbrush, Pencil, Trash2 } from "lucide-react";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import { HistoryTaskOrganizationMenu } from "@/components/organization/task-organization-menu";
import { ContextMenuItem } from "@/components/ui/context-menu";
import {
  HistoryOpenInBackgroundMenuItem,
  HistoryOpenInNewWindowMenuItem,
} from "@/components/epics/history-row-open-menu-items";
import { type HistoryNewWindowFlow } from "@/components/epics/use-history-open-in-new-window";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useHistoryTitleRename } from "@/components/epics/history-title-rename";
import { cn } from "@/lib/utils";
import {
  historyRowTimeLabel,
  type HistoryItem,
  type HistorySortOption,
} from "@/components/home/data/home-page.data";
import { HistoryRowLink } from "@/components/epics/history-row-link";
import { HistoryTaskRow } from "@/components/epics/history-task-row";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";
import { useHistoryRowRights } from "@/components/epics/use-history-row";

interface EpicsListRowProps {
  readonly item: HistoryItem;
  readonly sort: HistorySortOption;
  readonly onToggleSelection: (id: string) => void;
  readonly onRequestDelete: (ids: ReadonlyArray<string>) => void;
  readonly onSetPinned: (epicId: string, pinned: boolean) => void;
  readonly isPinPending: boolean;
  readonly onSelectEpic: ((epicId: string) => void) | null;
  readonly onOpenItem: ((item: HistoryItem) => void) | null;
  readonly onOpenInNewWindow: HistoryNewWindowFlow["requestOpen"];
  readonly openInNewWindowAvailable: boolean;
  readonly worktrees: readonly WorktreeHostEntryV12[];
  readonly isOpen: boolean;
  /** Arrow-key traversal, bound to the link covering the whole card. */
  readonly onRowKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}

/** One task in the picker; History's own page draws `HistoryPageRow`. */
export const EpicsListRow = memo(function EpicsListRow(
  props: EpicsListRowProps,
) {
  const { item, isOpen, onToggleSelection } = props;
  const isPhase = item.taskType === "phase";
  const displayTitle = historyItemDisplayTitle(item);
  const {
    canEditTitle,
    isDeleteInFlight,
    canDeleteItem,
    deleteDisabledTooltip,
  } = useHistoryRowRights(item);
  const {
    isEditing: isRenaming,
    startEditing: startRenaming,
    inputProps: renameInputProps,
    titleBusy,
  } = useHistoryTitleRename(item, canEditTitle);
  const toggleSelection = () => {
    if (canDeleteItem) onToggleSelection(item.epicId);
  };
  const selectionCheckbox = (
    <button
      type="button"
      role="checkbox"
      aria-checked={false}
      aria-disabled={!canDeleteItem}
      aria-label={`Select ${displayTitle}`}
      data-testid="epics-list-row-select"
      className={cn(
        "flex size-4 items-center justify-center rounded-sm border border-border bg-background text-transparent opacity-0 transition-[border-color,background-color,color,opacity] outline-none hover:border-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 active:border-foreground active:press-scrim",
        canDeleteItem
          ? "cursor-pointer group-hover/list-row:opacity-100"
          : "cursor-not-allowed group-hover/list-row:opacity-50 focus-visible:opacity-50",
      )}
      onClick={canDeleteItem ? toggleSelection : blockPress}
    >
      <Check className="size-3" />
    </button>
  );
  return (
    <HistoryTaskRow
      item={item}
      timeLabel={historyRowTimeLabel(item, props.sort)}
      selectionControl={
        canDeleteItem ? (
          selectionCheckbox
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>{selectionCheckbox}</TooltipTrigger>
            <TooltipContent>{deleteDisabledTooltip}</TooltipContent>
          </Tooltip>
        )
      }
      renderInteractionTarget={(describedBy) => (
        <HistoryRowLink
          item={item}
          isOpen={isOpen}
          isDeleting={isDeleteInFlight}
          describedBy={describedBy}
          tabStop
          onSelectEpic={props.onSelectEpic}
          onOpenItem={props.onOpenItem}
          onToggleSelection={toggleSelection}
          onKeyDown={props.onRowKeyDown}
        />
      )}
      renameEditor={
        isRenaming ? (
          <input
            {...renameInputProps}
            type="text"
            aria-label={`Rename ${displayTitle}`}
            data-testid="epics-list-row-title-input"
            className="pointer-events-auto w-full min-w-0 flex-1 rounded border border-input bg-background/90 px-1.5 py-0.5 font-medium text-foreground outline-none focus:border-ring/70 focus-visible:ring-0"
          />
        ) : null
      }
      deleteControl={
        <HistoryRowDeleteControl
          item={item}
          canDeleteItem={canDeleteItem}
          deleteDisabledTooltip={deleteDisabledTooltip}
          onRequestDelete={props.onRequestDelete}
        />
      }
      sweepControl={
        isPhase || props.worktrees.length > 0 ? null : (
          <HistoryRowNoSweep displayTitle={displayTitle} />
        )
      }
      hasSweepControl={!isPhase}
      contextMenuItems={
        isPhase ? null : (
          <>
            <ContextMenuItem
              disabled={!canEditTitle || titleBusy}
              onSelect={startRenaming}
              data-testid="epics-list-row-rename-menu"
            >
              <Pencil />
              Rename
            </ContextMenuItem>
            <HistoryTaskOrganizationMenu
              item={item}
              canEdit={canEditTitle}
              dropdown={false}
            />
            <HistoryOpenInBackgroundMenuItem
              item={item}
              isOpen={isOpen}
              dropdown={false}
            />
          </>
        )
      }
      organization={{ canEdit: canEditTitle }}
      openInNewWindowControl={
        props.openInNewWindowAvailable ? (
          <HistoryOpenInNewWindowMenuItem
            onSelect={() => {
              if (!isDeleteInFlight) props.onOpenInNewWindow(item);
            }}
          />
        ) : null
      }
      onSetPinned={props.onSetPinned}
      isPinPending={props.isPinPending}
      pinAlwaysVisible={false}
      showOpenBadge
      isOpen={isOpen}
      worktrees={props.worktrees}
      isDeleting={isDeleteInFlight}
    />
  );
});

function blockPress(event: MouseEvent<HTMLElement>): void {
  event.preventDefault();
  event.stopPropagation();
}

/**
 * The picker sweeps nothing; it only says so of a task with nothing to sweep.
 * `aria-disabled` rather than `disabled`, matching the delete control: a truly
 * disabled button swallows pointer events, and the tooltip is the only place
 * the reason is stated.
 */
function HistoryRowNoSweep(props: {
  readonly displayTitle: string;
}): ReactNode {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-disabled="true"
          aria-label={`No worktrees to sweep for ${props.displayTitle}`}
          data-testid="epics-list-row-sweep-disabled"
          className="absolute right-11 top-1/2 inline-flex size-8 -translate-y-1/2 cursor-not-allowed items-center justify-center rounded-md text-muted-foreground/50 opacity-0 transition-opacity outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 group-hover:opacity-100"
          onClick={blockPress}
        >
          <Paintbrush className="size-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent>This task has no worktrees on this host</TooltipContent>
    </Tooltip>
  );
}

function HistoryRowDeleteControl(props: {
  readonly item: HistoryItem;
  readonly canDeleteItem: boolean;
  readonly deleteDisabledTooltip: string;
  readonly onRequestDelete: (ids: ReadonlyArray<string>) => void;
}): ReactNode {
  if (props.canDeleteItem) {
    return (
      <Button
        type="button"
        variant="muted-destructive"
        size="icon-sm"
        aria-label={`Delete ${historyItemDisplayTitle(props.item)}`}
        aria-haspopup="dialog"
        data-testid="epics-list-row-delete"
        className="absolute right-2 top-1/2 -translate-y-1/2 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
        onClick={() => {
          props.onRequestDelete([props.item.epicId]);
        }}
      >
        <Trash2 />
      </Button>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-disabled="true"
          aria-label={`Cannot delete ${historyItemDisplayTitle(props.item)}`}
          data-testid="epics-list-row-delete-disabled"
          className="absolute right-2 top-1/2 inline-flex size-8 -translate-y-1/2 cursor-not-allowed items-center justify-center rounded-md text-muted-foreground/50 opacity-0 transition-opacity outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 group-hover:opacity-100"
          onClick={blockPress}
        >
          <Trash2 className="size-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent>{props.deleteDisabledTooltip}</TooltipContent>
    </Tooltip>
  );
}

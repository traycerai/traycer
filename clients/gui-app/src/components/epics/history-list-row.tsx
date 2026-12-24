import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import { TASK_MOVING_REASON } from "@/lib/task-move/task-move-progress";
import { HistoryTaskOrganizationMenu } from "@/components/organization/task-organization-menu";
import { memo, type ReactNode, useCallback } from "react";
import { Link } from "@tanstack/react-router";
import { Check, Paintbrush, Pencil, Trash2 } from "lucide-react";
import { ContextMenuItem } from "@/components/ui/context-menu";
import {
  HistoryOpenInBackgroundMenuItem,
  HistoryOpenInNewWindowMenuItem,
} from "@/components/epics/history-row-open-menu-items";
import { openHistoryItemInBackground } from "@/components/epics/open-history-item-in-background";
import { type HistoryNewWindowFlow } from "@/components/epics/use-history-open-in-new-window";
import { Button } from "@/components/ui/button";
import { namesHostOutsideSurface } from "@/components/epics/sweep-host-model";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useIsEpicDeleteInFlight } from "@/hooks/epic/use-epic-batch-delete-mutation";
import { historyRowDeletingLinkProps } from "@/components/epics/history-row-deleting-attributes";
import { DELETE_IN_FLIGHT_TOOLTIP } from "@/components/epics/history-row-deleting-indicator";
import { useHistoryTitleRename } from "@/components/epics/history-title-rename";
import { cn } from "@/lib/utils";
import type {
  HistoryItem,
  HistorySortOption,
} from "@/components/home/data/home-page.data";
import {
  canDeleteHistoryItem,
  canEditHistoryItemTitle,
  historyRowTimeLabel,
} from "@/components/home/data/home-page.data";
import { HistoryTaskRow } from "@/components/epics/history-task-row";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";
import { useHistoryOpenItem } from "@/components/epics/use-history-open-item";
import { onMiddleClick } from "@/lib/dom/on-middle-click";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";

const NO_DELETE_PERMISSION_TOOLTIP =
  "You don't have permission to delete this task.";
const PRESERVED_ORPHAN_DELETE_TOOLTIP =
  "This task was already deleted. Only its unsynced edits remain, so there is nothing left to delete.";
// States the CONDITION rather than predicting a reconnect, for the same reason
// the pin tooltip does: the session may be unverified because authn refused the
// credential, which no amount of waiting fixes - only signing in again does.
// "Once it is" covers both the transient recovery and the re-sign-in without
// promising either.
const UNVERIFIED_SESSION_DELETE_TOOLTIP =
  "Your sign-in couldn't be confirmed. Deleting this task will work again once it is.";

interface EpicsListRowProps {
  readonly item: HistoryItem;
  readonly sort: HistorySortOption;
  readonly selectionMode: boolean;
  /** False for the read-only `variant="picker"` embed - disables the sweep
   * affordance instead of leaving it live-looking but inert. */
  readonly selectionEnabled: boolean;
  readonly isSelected: boolean;
  readonly onToggleSelection: (id: string) => void;
  readonly onRequestDelete: (ids: ReadonlyArray<string>) => void;
  readonly onRequestSweep: (epicId: string) => void;
  readonly onSetPinned: (epicId: string, pinned: boolean) => void;
  readonly isPinPending: boolean;
  readonly onSelectEpic: ((epicId: string) => void) | null;
  readonly onOpenItem: ((item: HistoryItem) => void) | null;
  readonly onOpenInNewWindow: HistoryNewWindowFlow["requestOpen"];
  readonly openInNewWindowAvailable: boolean;
  readonly worktrees: readonly WorktreeHostEntryV12[];
  /** See `EpicsListBodyProps.surfaceHostId`. */
  readonly surfaceHostId: string | null;
  readonly isOpen: boolean;
  /** Arrow-key traversal, bound to whichever control covers the whole card. */
  readonly onRowKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
}

/**
 * Marks a row activation target that opens a tooltip of its own on focus (the
 * selection-mode toggle of a row that cannot be selected). `onRowFocus` does
 * not hold a status mark's tooltip open beside it - see `HistoryRowStatusSlot`.
 */
const ROW_TARGET_OWN_TOOLTIP_ATTRIBUTE = "data-history-row-target-own-tooltip";

export const EpicsListRow = memo(function EpicsListRow(
  props: EpicsListRowProps,
) {
  const {
    item,
    sort,
    selectionMode,
    selectionEnabled,
    isSelected,
    onToggleSelection,
    onRequestDelete,
    onRequestSweep,
    onSetPinned,
    isPinPending,
    onSelectEpic,
    onOpenItem,
    onOpenInNewWindow,
    openInNewWindowAvailable,
    worktrees,
    surfaceHostId,
    isOpen,
    onRowKeyDown,
  } = props;
  const isPhase = item.taskType === "phase";
  const rowSweep = useHistoryRowSweep({
    item,
    worktrees,
    surfaceHostId,
    selectionMode,
    selectionEnabled,
    onRequestSweep,
  });
  const displayTitle = historyItemDisplayTitle(item);
  // The same verdict the panel gates selection on, read here too rather than
  // threaded down as a prop: this row renders for a picker variant that never
  // computes the panel's copy, and a control that admits on a rule its own
  // panel does not is how the class reopens at a second surface.
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  // A moving task's title and labels wait for the move to end.
  const moving = useTaskMoveFreeze(item.epicId) !== null;
  const canEditTitle =
    canEditHistoryItemTitle(item, cloudAuthorized) && !moving;
  const { isDeleteInFlight, canDeleteItem, deleteDisabledTooltip } =
    useHistoryRowDeleteGate(item, cloudAuthorized, moving);
  const selectionDisabled = historySelectionDisabled(
    selectionMode,
    canDeleteItem,
  );
  const openHistoryItem = useHistoryOpenItem({ onSelectEpic, onOpenItem });
  const linkTabId = useEpicCanvasStore(
    (s) => s.resolveTabIdForEpic(item.epicId) ?? item.epicId,
  );
  const openInNewWindow = useCallback(() => {
    if (isDeleteInFlight) return;
    onOpenInNewWindow(item);
  }, [isDeleteInFlight, onOpenInNewWindow, item]);
  const {
    isEditing: isRenaming,
    startEditing: startRenaming,
    inputProps: renameInputProps,
    titleBusy,
  } = useHistoryTitleRename(item, canEditTitle);
  const openEpic = useCallback(() => {
    openHistoryItem(item);
  }, [item, openHistoryItem]);
  const toggleEpicSelection = () => {
    if (!canDeleteItem) return;
    onToggleSelection(item.epicId);
  };
  const openEpicRow = (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      toggleEpicSelection();
      return;
    }
    openEpic();
  };
  // A middle button arrives as `auxclick`, never `click` (`on-middle-click.ts`),
  // and the app's convention for it is a background open (`tile-open/intent.ts`
  // maps `button === 1` to `background`). Without this the anchor's own
  // default ran instead - a window open the desktop shell denies. A phase has
  // no background open (see `backgroundMenuItem`) and opens in place.
  const openEpicRowInBackground = (
    event: React.MouseEvent<HTMLAnchorElement>,
  ) => {
    event.preventDefault();
    if (isPhase) {
      openEpic();
      return;
    }
    // `openEpic` is gated in `useHistoryOpenItem`; the background open is not.
    if (isDeleteInFlight) return;
    openHistoryItemInBackground(item, isOpen);
  };
  const blockUnavailableDeleteAction = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();
    },
    [],
  );
  const checkboxChecked = historyCheckboxChecked(isSelected, canDeleteItem);
  const checkboxVisibilityClass = historySelectionCheckboxVisibility({
    selectionMode,
    isSelected,
    canDeleteItem,
  });
  const selectionCheckbox = (
    <button
      type="button"
      role="checkbox"
      aria-checked={checkboxChecked}
      aria-disabled={!canDeleteItem}
      aria-label={`Select ${displayTitle}`}
      data-testid="epics-list-row-select"
      className={cn(
        "flex size-4 items-center justify-center rounded-sm border transition-[border-color,background-color,color,opacity] outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50",
        checkboxVisibilityClass,
        canDeleteItem ? "cursor-pointer" : "cursor-not-allowed",
        isSelected && canDeleteItem
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-background text-transparent hover:border-foreground active:border-foreground active:press-scrim",
      )}
      onClick={
        canDeleteItem ? toggleEpicSelection : blockUnavailableDeleteAction
      }
    >
      <Check className="size-3" />
    </button>
  );
  const selectionControl = canDeleteItem ? (
    selectionCheckbox
  ) : (
    <Tooltip>
      <TooltipTrigger asChild>{selectionCheckbox}</TooltipTrigger>
      <TooltipContent>{deleteDisabledTooltip}</TooltipContent>
    </Tooltip>
  );
  const deleteControl = selectionMode ? null : (
    <HistoryRowDeleteControl
      item={item}
      canDeleteItem={canDeleteItem}
      deleteDisabledTooltip={deleteDisabledTooltip}
      onRequestDelete={onRequestDelete}
      onBlockUnavailableDelete={blockUnavailableDeleteAction}
    />
  );
  return (
    <HistoryTaskRow
      item={item}
      timeLabel={historyRowTimeLabel(item, sort)}
      selectionMode={selectionMode}
      selectionDisabled={selectionDisabled}
      selectedForDelete={historySelectedForDelete({
        selectionMode,
        isSelected,
        canDeleteItem,
      })}
      selectionControl={selectionControl}
      renderInteractionTarget={(describedBy) =>
        selectionMode ? (
          <HistorySelectionOverlay
            item={item}
            canDeleteItem={canDeleteItem}
            deleteDisabledTooltip={deleteDisabledTooltip}
            describedById={describedBy}
            onToggleSelection={toggleEpicSelection}
            onBlockUnavailableDelete={blockUnavailableDeleteAction}
            onRowKeyDown={onRowKeyDown}
          />
        ) : (
          <Link
            aria-describedby={describedBy}
            to="/epics/$epicId/$tabId"
            params={{ epicId: item.epicId, tabId: linkTabId }}
            search={{
              focusedAt: undefined,
              focusArtifactId: undefined,
              focusAgentPublicId: undefined,
              focusThreadId: undefined,
              migrationSource: isPhase ? "phase" : undefined,
              focusPaneId: undefined,
              focusTileInstanceId: undefined,
            }}
            onClick={openEpicRow}
            onAuxClick={onMiddleClick(openEpicRowInBackground)}
            onKeyDown={onRowKeyDown}
            aria-label={`Open task ${displayTitle}`}
            {...historyRowDeletingLinkProps(isDeleteInFlight)}
            data-history-row-target=""
            className={cn(
              "absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              isDeleteInFlight && "cursor-not-allowed",
            )}
          />
        )
      }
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
      deleteControl={deleteControl}
      sweepControl={
        <HistoryRowSweepControl sweep={rowSweep} displayTitle={displayTitle} />
      }
      sweepMenuItem={
        rowSweep.canSweep ? <HistorySweepMenuItem sweep={rowSweep} /> : null
      }
      hasSweepControl={rowSweep.isVisible}
      contextMenuItems={
        isPhase ? null : (
          <>
            {selectionMode ? null : (
              <ContextMenuItem
                disabled={!canEditTitle || titleBusy}
                onSelect={startRenaming}
                data-testid="epics-list-row-rename-menu"
              >
                <Pencil />
                Rename
              </ContextMenuItem>
            )}
            <HistoryTaskOrganizationMenu item={item} canEdit={canEditTitle} />
            <HistoryOpenInBackgroundMenuItem item={item} isOpen={isOpen} />
          </>
        )
      }
      organization={{ canEdit: canEditTitle }}
      openInNewWindowControl={
        openInNewWindowAvailable ? (
          <HistoryOpenInNewWindowMenuItem onSelect={openInNewWindow} />
        ) : null
      }
      onSetPinned={onSetPinned}
      isPinPending={isPinPending}
      pinAlwaysVisible={false}
      showOpenBadge
      isOpen={isOpen}
      worktrees={worktrees}
      isDeleting={isDeleteInFlight}
    />
  );
});

function historySelectionDisabled(
  selectionMode: boolean,
  canDeleteItem: boolean,
): boolean {
  return selectionMode && !canDeleteItem;
}

/**
 * The row's delete admission plus the reason shown when it is refused. The
 * in-flight arm sits ahead of the static verdict: deletion runs in the
 * background and the dialog closes at kickoff, so this row is back on screen
 * before the host has answered, and a second `epic.batchDelete` for the same
 * id is not deduplicated anywhere on the wire.
 */
function useHistoryRowDeleteGate(
  item: HistoryItem,
  cloudAuthorized: boolean,
  moving: boolean,
): {
  readonly isDeleteInFlight: boolean;
  readonly canDeleteItem: boolean;
  readonly deleteDisabledTooltip: string;
} {
  const isDeleteInFlight = useIsEpicDeleteInFlight(item.epicId);
  if (isDeleteInFlight) {
    return {
      isDeleteInFlight,
      canDeleteItem: false,
      deleteDisabledTooltip: DELETE_IN_FLIGHT_TOOLTIP,
    };
  }
  if (moving) {
    return {
      isDeleteInFlight,
      canDeleteItem: false,
      deleteDisabledTooltip: TASK_MOVING_REASON,
    };
  }
  return {
    isDeleteInFlight,
    canDeleteItem: canDeleteHistoryItem(item, cloudAuthorized),
    deleteDisabledTooltip: historyDeleteDisabledTooltip(item, cloudAuthorized),
  };
}

function historyDeleteDisabledTooltip(
  item: HistoryItem,
  cloudAuthorized: boolean,
): string {
  // Ahead of the role arms: a preserved orphan can carry an `owner` role and
  // still be undeletable, so a role-derived reason would read as a permissions
  // problem the user could fix by asking someone.
  if (item.isPreservedOrphan === true) return PRESERVED_ORPHAN_DELETE_TOOLTIP;
  // Also ahead of them, and for the sharper version of that reason: an
  // unverified session leaves every role on screen exactly as it was, so a
  // withdrawn verdict reported as "you don't have permission" sends the user to
  // ask a collaborator for access they already hold. Behind the orphan arm
  // though - that row could never be deleted, verdict or not, and naming the
  // recoverable condition for it would be the same misdirection in reverse.
  if (!cloudAuthorized && item.isLocalHome !== true) {
    return UNVERIFIED_SESSION_DELETE_TOOLTIP;
  }
  return NO_DELETE_PERMISSION_TOOLTIP;
}

function historyCheckboxChecked(
  isSelected: boolean,
  canDeleteItem: boolean,
): boolean {
  return isSelected && canDeleteItem;
}

function historySelectedForDelete(args: {
  readonly selectionMode: boolean;
  readonly isSelected: boolean;
  readonly canDeleteItem: boolean;
}): boolean {
  return args.selectionMode && args.isSelected && args.canDeleteItem;
}

interface HistoryRowSweepState {
  /** The control renders at all (hidden for phases / during selection). */
  readonly isVisible: boolean;
  /** There is something to open the dialog for. */
  readonly canSweep: boolean;
  readonly requestSweep: () => void;
}

/**
 * Sweep is offered whenever the task owns worktrees on this host, eligible or
 * not: the dialog lists every worktree with its proof state and pre-checks
 * only the safe ones, so the affordance no longer pre-judges eligibility.
 * Cheap and reactive - derived from the same enriched listing the PR pills
 * already join, with no extra host call to render the affordance.
 *
 * ...OR the Task's own provenance names a machine other than this one. That
 * second clause is the multi-host half, and it is not a nicety: the listing
 * above is THIS host's, so without it the host picker behind this control is
 * unreachable for precisely the Tasks it exists for. Still zero-RPC -
 * `chatHostIds` is already on the row - and still a hint, with the dialog's
 * own act-time proof as the judge. See `namesHostOutsideSurface` for what the
 * hint under- and over-claims.
 */
function useHistoryRowSweep(args: {
  readonly item: HistoryItem;
  readonly worktrees: readonly WorktreeHostEntryV12[];
  /** The host `worktrees` was listed from — see `EpicsListBodyProps`. */
  readonly surfaceHostId: string | null;
  readonly selectionMode: boolean;
  readonly selectionEnabled: boolean;
  readonly onRequestSweep: (epicId: string) => void;
}): HistoryRowSweepState {
  const {
    item,
    worktrees,
    surfaceHostId,
    selectionMode,
    selectionEnabled,
    onRequestSweep,
  } = args;
  const requestSweep = useCallback(() => {
    onRequestSweep(item.epicId);
  }, [item.epicId, onRequestSweep]);
  // Visible-but-disabled when the Task owns no worktrees, matching how the
  // delete control and the bulk Sweep button behave: the affordance keeps its
  // place in the row instead of appearing and disappearing per row. Phases are
  // still skipped entirely - they never have worktrees, so a permanently dead
  // control there would be noise rather than consistency. The read-only picker
  // embed (`selectionEnabled=false`) uses the same disabled treatment rather
  // than a live-looking button whose click is silently neutered upstream.
  const hasSweepTarget =
    worktrees.length > 0 ||
    namesHostOutsideSurface({ hostIds: item.chatHostIds, surfaceHostId });
  return {
    isVisible: !selectionMode && item.taskType !== "phase",
    canSweep:
      selectionEnabled &&
      !selectionMode &&
      item.taskType !== "phase" &&
      hasSweepTarget,
    requestSweep,
  };
}

function HistoryRowSweepControl(props: {
  readonly sweep: HistoryRowSweepState;
  readonly displayTitle: string;
}): ReactNode {
  if (!props.sweep.isVisible) return null;
  if (props.sweep.canSweep) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Sweep worktrees for ${props.displayTitle}`}
            aria-haspopup="dialog"
            data-testid="epics-list-row-sweep"
            className="absolute right-11 top-1/2 -translate-y-1/2 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
            onClick={props.sweep.requestSweep}
          >
            <Paintbrush />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Sweep this task's worktrees</TooltipContent>
      </Tooltip>
    );
  }
  // `aria-disabled` rather than `disabled`, matching the delete control: a
  // truly disabled button swallows pointer events, and the tooltip is the only
  // place the reason is stated.
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-disabled="true"
          aria-label={`No worktrees to sweep for ${props.displayTitle}`}
          data-testid="epics-list-row-sweep-disabled"
          className="absolute right-11 top-1/2 inline-flex size-8 -translate-y-1/2 cursor-not-allowed items-center justify-center rounded-md text-muted-foreground/50 opacity-0 transition-opacity outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 group-hover:opacity-100"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <Paintbrush className="size-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent>This task has no worktrees on this host</TooltipContent>
    </Tooltip>
  );
}

function HistorySweepMenuItem(props: {
  readonly sweep: HistoryRowSweepState;
}): ReactNode {
  if (!props.sweep.canSweep) return null;
  return (
    <ContextMenuItem
      onSelect={props.sweep.requestSweep}
      data-testid="epics-list-row-sweep-menu"
    >
      <Paintbrush />
      Sweep Worktrees…
    </ContextMenuItem>
  );
}

function historySelectionCheckboxVisibility(args: {
  readonly selectionMode: boolean;
  readonly isSelected: boolean;
  readonly canDeleteItem: boolean;
}): string {
  if (args.selectionMode || (args.isSelected && args.canDeleteItem)) {
    return args.canDeleteItem ? "opacity-100" : "opacity-50";
  }
  if (args.canDeleteItem) {
    return "opacity-0 group-hover/list-row:opacity-100";
  }
  return "opacity-0 group-hover/list-row:opacity-50 focus-visible:opacity-50";
}

function HistorySelectionOverlay(props: {
  readonly item: HistoryItem;
  readonly canDeleteItem: boolean;
  readonly deleteDisabledTooltip: string;
  /** The row's status slot, so the toggle is described by the same sentence
   * the overlay link is - see `HistoryRowStatusSlot`. */
  readonly describedById: string;
  readonly onToggleSelection: () => void;
  readonly onBlockUnavailableDelete: (
    event: React.MouseEvent<HTMLElement>,
  ) => void;
  readonly onRowKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
}): ReactNode {
  if (props.canDeleteItem) {
    return (
      <button
        type="button"
        aria-label={`Toggle selection for ${historyItemDisplayTitle(props.item)}`}
        aria-describedby={props.describedById}
        data-history-row-target=""
        className="absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        onClick={props.onToggleSelection}
        onKeyDown={props.onRowKeyDown}
      />
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-disabled="true"
          aria-label={`Cannot select ${historyItemDisplayTitle(props.item)}`}
          aria-describedby={props.describedById}
          data-history-row-target=""
          {...{ [ROW_TARGET_OWN_TOOLTIP_ATTRIBUTE]: "" }}
          className="absolute inset-0 cursor-not-allowed rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          onClick={props.onBlockUnavailableDelete}
          onKeyDown={props.onRowKeyDown}
        />
      </TooltipTrigger>
      <TooltipContent>{props.deleteDisabledTooltip}</TooltipContent>
    </Tooltip>
  );
}

function HistoryRowDeleteControl(props: {
  readonly item: HistoryItem;
  readonly canDeleteItem: boolean;
  readonly deleteDisabledTooltip: string;
  readonly onRequestDelete: (ids: ReadonlyArray<string>) => void;
  readonly onBlockUnavailableDelete: (
    event: React.MouseEvent<HTMLElement>,
  ) => void;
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
          onClick={props.onBlockUnavailableDelete}
        >
          <Trash2 className="size-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent>{props.deleteDisabledTooltip}</TooltipContent>
    </Tooltip>
  );
}

import {
  OrganizationMetadata,
  HistoryImportedStatus,
} from "@/components/organization/organization-metadata";
import {
  use,
  type FocusEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Ellipsis, Pin, PinOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { HistoryRowLeadingIcon } from "@/components/epics/epics-list-shared";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";
import { historyRowDeletingAttributes } from "@/components/epics/history-row-deleting-attributes";
import {
  DELETE_IN_FLIGHT_TOOLTIP,
  HistoryRowDeletingIndicator,
} from "@/components/epics/history-row-deleting-indicator";
import {
  historyPinControlLabel,
  historyPinUnavailableReason,
  historyPinUnavailableTooltip,
} from "@/components/epics/history-pin-availability";
import {
  historyRowProvenance,
  historyRowProvenanceLabel,
  type HistoryRowProvenance,
} from "@/components/epics/history-row-provenance";
import { ImportedUnseenDot } from "@/components/session-import/imported-unseen-dot";
import { TeamTaskChip } from "@/components/epics/team-task-chip";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  ContextMenuSeparator,
  ContextMenuItem,
} from "@/components/ui/context-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useHistoryRowLocalHomePinSupported } from "@/hooks/epic/use-epic-pin-local-home-support";
import {
  closeOpenTooltips,
  StatusGlyphFocusContext,
  useStatusGlyphFocusHold,
} from "@/components/notifications/status-glyph-focus";
import { ROW_TARGET_SELECTOR } from "@/components/epics/use-history-list-keyboard-nav";
import { cn } from "@/lib/utils";
import { WorktreePrPills } from "@/components/worktree/worktree-pr-metadata";
import { worktreePrReferences } from "@/components/worktree/worktree-pr-metadata-model";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { HistorySearchQueryContext } from "@/components/epics/history-search-query-context";
import { MatchedText } from "@/components/matched-text";

const ROW_TARGET_OWN_TOOLTIP_ATTRIBUTE = "data-history-row-target-own-tooltip";
// The widest `historyRowTimeLabel`, which is also room for one PR pill and
// the overflow control that take the time's place on hover.
const WIDEST_ACTIVITY_LABEL = "updated Sep 30, 2025";

export interface HistoryTaskRowProps {
  readonly item: HistoryItem;
  readonly timeLabel: string;
  readonly organization: { readonly canEdit: boolean } | null;
  readonly selectionMode: boolean;
  readonly selectionDisabled: boolean;
  readonly selectedForDelete: boolean;
  readonly selectionControl: ReactNode;
  readonly renderInteractionTarget: (describedBy: string) => ReactNode;
  readonly renameEditor: ReactNode;
  readonly deleteControl: ReactNode;
  readonly sweepControl: ReactNode;
  readonly hasSweepControl: boolean;
  /**
   * The row's right-click menu, in three groups: ways to open it, then pin,
   * rename and labels, then what removes something. Pin comes from
   * `onSetPinned`. No menu at all where `openMenuItems` is null.
   */
  readonly openMenuItems: ReactNode;
  readonly organizeMenuItems: ReactNode;
  readonly removeMenuItems: ReactNode;
  readonly onSetPinned: ((epicId: string, pinned: boolean) => void) | null;
  readonly isPinPending: boolean;
  readonly pinAlwaysVisible: boolean;
  readonly showOpenBadge: boolean;
  readonly isOpen: boolean;
  readonly worktrees: readonly WorktreeHostEntryV12[];
  /**
   * The task's deletion is in flight. The row then shows the delete in
   * progress where its actions sit, and drops every action and menu: none of
   * them means anything for a task about to be gone. The caller's interaction
   * target still renders (it carries keyboard traversal) and refuses to open.
   */
  readonly isDeleting: boolean;
}

export function HistoryTaskRow(props: HistoryTaskRowProps): ReactNode {
  const statusDescriptionId = useId();
  const importedDescriptionId = useId();
  const rowDescribedBy = `${statusDescriptionId} ${importedDescriptionId}`;
  const pointerPressRef = useRef(false);
  const focusSessionRef = useRef(0);
  const [rowFocusSession, setRowFocusSession] = useState<number | null>(null);
  const forgetPointerPressRef = useRef<(() => void) | null>(null);
  const rememberPointerPress = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      forgetPointerPressRef.current?.();
      pointerPressRef.current = true;
      const ownerDocument = event.currentTarget.ownerDocument;
      const forgetPointerPress = () => {
        pointerPressRef.current = false;
        forgetPointerPressRef.current = null;
        ownerDocument.removeEventListener("pointerup", forgetPointerPress);
        ownerDocument.removeEventListener("pointercancel", forgetPointerPress);
      };
      forgetPointerPressRef.current = forgetPointerPress;
      ownerDocument.addEventListener("pointerup", forgetPointerPress);
      ownerDocument.addEventListener("pointercancel", forgetPointerPress);
    },
    [],
  );
  useEffect(
    () => () => {
      forgetPointerPressRef.current?.();
    },
    [],
  );
  const onRowFocus = useCallback((event: FocusEvent<HTMLDivElement>) => {
    const byPointer = pointerPressRef.current;
    pointerPressRef.current = false;
    const keyboardFocused =
      !byPointer &&
      event.target.matches(ROW_TARGET_SELECTOR) &&
      !event.target.hasAttribute(ROW_TARGET_OWN_TOOLTIP_ATTRIBUTE);
    focusSessionRef.current += 1;
    if (keyboardFocused) closeOpenTooltips(event.currentTarget.ownerDocument);
    setRowFocusSession(keyboardFocused ? focusSessionRef.current : null);
  }, []);
  const onRowBlur = useCallback(() => {
    setRowFocusSession(null);
  }, []);
  const isDeleting = props.isDeleting;
  const displayTitle = historyItemDisplayTitle(props.item);
  const searchQuery = use(HistorySearchQueryContext);
  const rowCard = (
    <div
      data-testid="epics-list-row-card"
      data-selection-disabled={props.selectionDisabled ? "true" : undefined}
      {...historyRowDeletingAttributes(isDeleting)}
      onPointerDown={rememberPointerPress}
      onFocus={onRowFocus}
      onBlur={onRowBlur}
      className={historyRowCardClassName({
        selectionDisabled: props.selectionDisabled,
        selectedForDelete: props.selectedForDelete,
        isDeleting,
      })}
    >
      {props.renderInteractionTarget(rowDescribedBy)}
      <div
        className={historyRowContentClassName(
          props.hasSweepControl,
          // Its room stays while tasks are being selected, or the columns
          // before it would jump.
          !isDeleting && props.openMenuItems !== null,
        )}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden max-md:basis-full">
          <HistoryRowStatusSlot
            id={statusDescriptionId}
            rowFocusSession={rowFocusSession}
          >
            <HistoryRowLeadingIcon item={props.item} />
          </HistoryRowStatusSlot>
          {props.renameEditor ?? (
            <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
              <span className="truncate font-medium text-foreground">
                <MatchedText
                  text={displayTitle}
                  query={searchQuery}
                  part={null}
                />
              </span>
              <HistoryRowStatusSlot
                id={importedDescriptionId}
                rowFocusSession={null}
              >
                {props.organization === null ? (
                  <ImportedUnseenDot epicId={props.item.epicId} />
                ) : (
                  <HistoryImportedStatus item={props.item} />
                )}
              </HistoryRowStatusSlot>
              <HistoryTeamChip teamId={props.item.teamId} />
              {props.onSetPinned === null || isDeleting ? null : (
                <HistoryPinControl
                  item={props.item}
                  isPending={props.isPinPending}
                  selectionMode={props.selectionMode}
                  alwaysVisible={props.pinAlwaysVisible}
                  onSetPinned={props.onSetPinned}
                />
              )}
            </span>
          )}
        </span>
        {props.organization === null ? null : (
          <OrganizationMetadata
            taskId={props.item.epicId}
            canEdit={organizationCanEdit(
              props.organization.canEdit,
              isDeleting,
            )}
            fallback={props.item.organization}
          />
        )}
        {props.showOpenBadge ? (
          <HistoryOpenBadge epicId={props.item.epicId} isOpen={props.isOpen} />
        ) : null}
        <HistoryRowTrailingMetadata
          epicId={props.item.epicId}
          hasActions={!isDeleting && props.deleteControl !== null}
          hasSweepControl={props.hasSweepControl}
          isDeleting={isDeleting}
          selectionMode={props.selectionMode}
          updatedLabel={props.timeLabel}
          worktrees={props.worktrees}
          provenance={historyRowProvenance(props.item)}
        />
      </div>
      <HistoryRowTrailingControls
        isDeleting={isDeleting}
        displayTitle={displayTitle}
        sweepControl={props.sweepControl}
        deleteControl={props.deleteControl}
      />
      {historyRowHasMenuButton(props) ? (
        <HistoryRowMenuButton displayTitle={displayTitle} />
      ) : null}
    </div>
  );
  return (
    <li
      data-testid="epics-list-row"
      data-pinned={props.item.isPinned}
      className={cn(
        "group/list-row flex items-stretch gap-1.5",
        // The checkbox hangs in the page margin, so the row keeps the search
        // box's edges.
        props.selectionControl !== null && "md:-ms-6.5",
      )}
    >
      {props.selectionControl === null ? null : (
        <div className="flex w-5 shrink-0 items-center justify-center">
          {props.selectionControl}
        </div>
      )}
      <HistoryRowContextMenu row={props}>{rowCard}</HistoryRowContextMenu>
    </li>
  );
}

/** Drawn while its row offers the right-click menu it opens. */
function historyRowHasMenuButton(row: HistoryTaskRowProps): boolean {
  return !row.isDeleting && !row.selectionMode && row.openMenuItems !== null;
}

/**
 * Opens the row's right-click menu under itself. A phone's rows hold to open
 * theirs, so it is not drawn there.
 */
function HistoryRowMenuButton(props: {
  readonly displayTitle: string;
}): ReactNode {
  return (
    <Button
      type="button"
      variant="muted"
      size="icon-sm"
      aria-label={`More actions for ${props.displayTitle}`}
      aria-haspopup="menu"
      data-history-row-menu=""
      data-testid="epics-list-row-more"
      className="absolute top-1/2 right-2 z-10 -translate-y-1/2 max-md:hidden pointer-coarse:hidden"
      onClick={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        event.currentTarget.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            button: 2,
            clientX: box.left,
            clientY: box.bottom,
          }),
        );
      }}
    >
      <Ellipsis />
    </Button>
  );
}

function rowMenuButton(row: HTMLElement | null): HTMLElement | null {
  return row?.querySelector<HTMLElement>("[data-history-row-menu]") ?? null;
}

/** The row's right-click menu, around the row; the row alone where it has none. */
function HistoryRowContextMenu(props: {
  readonly row: HistoryTaskRowProps;
  readonly children: ReactNode;
}): ReactNode {
  const { row } = props;
  const triggerRef = useRef<HTMLDivElement>(null);
  const dismissedRef = useRef(false);
  /** The row's own button had the focus as the menu opened. */
  const fromButtonRef = useRef(false);
  const pinnedRef = useRef(false);
  const renamingFromButtonRef = useRef(false);
  const isRenaming = row.renameEditor !== null;
  // The name's field takes the focus with it as it closes.
  useLayoutEffect(() => {
    if (isRenaming || !renamingFromButtonRef.current) return;
    renamingFromButtonRef.current = false;
    const button = rowMenuButton(triggerRef.current);
    if (button === null) return;
    const page = button.ownerDocument;
    if (page.activeElement === page.body) button.focus({ preventScroll: true });
  }, [isRenaming]);
  if (row.isDeleting || row.openMenuItems === null) return props.children;
  return (
    <ContextMenu
      onOpenChange={(open) => {
        if (!open) return;
        const button = rowMenuButton(triggerRef.current);
        fromButtonRef.current =
          button !== null && button.ownerDocument.activeElement === button;
        dismissedRef.current = false;
        pinnedRef.current = false;
      }}
    >
      <ContextMenuTrigger asChild ref={triggerRef}>
        {props.children}
      </ContextMenuTrigger>
      <ContextMenuContent
        onEscapeKeyDown={() => {
          dismissedRef.current = true;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // An item may have moved focus (Rename's field) or opened something
          // that takes it; a dismissal and Pin leave the person on the row.
          if (
            dismissedRef.current ||
            (pinnedRef.current && fromButtonRef.current)
          ) {
            rowMenuButton(triggerRef.current)?.focus({ preventScroll: true });
          }
          renamingFromButtonRef.current = fromButtonRef.current && isRenaming;
        }}
      >
        {row.openMenuItems}
        <ContextMenuSeparator className="last:hidden" />
        {row.onSetPinned === null || row.selectionMode ? null : (
          <HistoryPinMenuItem
            item={row.item}
            isPending={row.isPinPending}
            onSetPinned={row.onSetPinned}
            onChosen={() => {
              pinnedRef.current = true;
            }}
          />
        )}
        {row.organizeMenuItems}
        {row.removeMenuItems === null ||
        row.item.taskType === "phase" ? null : (
          <ContextMenuSeparator className="last:hidden" />
        )}
        {row.removeMenuItems}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function HistoryRowTrailingMetadata(props: {
  readonly epicId: string;
  /** Whether actions take the time's place on hover. */
  readonly hasActions: boolean;
  readonly hasSweepControl: boolean;
  readonly isDeleting: boolean;
  readonly selectionMode: boolean;
  readonly updatedLabel: string;
  readonly worktrees: readonly WorktreeHostEntryV12[];
  readonly provenance: HistoryRowProvenance | null;
}): ReactNode {
  const hasPrPills =
    !props.selectionMode && worktreePrReferences(props.worktrees).length > 0;
  return (
    <span
      className={cn(
        "grid shrink-0 items-center justify-items-end text-ui-xs max-md:flex max-md:min-w-0 max-md:gap-2 max-md:pl-6",
        // The pills stand beside the row's actions rather than under them.
        hasPrPills &&
          !props.isDeleting &&
          (props.hasSweepControl
            ? "md:group-hover/list-row:pr-17 md:group-focus-within/list-row:pr-17"
            : "md:group-hover/list-row:pr-9 md:group-focus-within/list-row:pr-9"),
        props.isDeleting && "md:pr-9",
      )}
    >
      {/* Holds the cell at the widest updated label, so every row's trailing
          block is the same width and the organization labels sitting against
          it line up down the list. */}
      <span
        aria-hidden
        className="invisible col-start-1 row-start-1 whitespace-nowrap max-md:hidden"
      >
        {WIDEST_ACTIVITY_LABEL}
      </span>
      <span
        className={cn(
          "col-start-1 row-start-1 text-muted-foreground",
          (hasPrPills || props.hasActions) &&
            "transition-opacity md:group-hover/list-row:opacity-0",
          hasPrPills
            ? "md:group-focus-within/list-row:opacity-0"
            : "md:group-has-[[data-history-row-action]:focus-visible]/list-row:opacity-0",
        )}
      >
        {props.updatedLabel}
        {props.provenance === null ? null : (
          <span
            data-testid={`epics-list-row-coarse-provenance-label-${props.provenance}`}
            className={cn(
              "hidden pointer-coarse:inline",
              props.provenance === "preserved-orphan" && "text-destructive",
            )}
          >
            {" · "}
            {historyRowProvenanceLabel(props.provenance)}
          </span>
        )}
      </span>
      {/* The pills swap in over the timestamp on hover and must fit inside
          the cell the timestamp sizes: `md:w-0 md:min-w-full` keeps them out
          of the cell's width while still filling it, and a single pill plus
          the overflow control is what fits without cutting a PR number. */}
      {hasPrPills ? (
        <WorktreePrPills
          worktrees={props.worktrees}
          detailOnHover
          maximumVisible={1}
          className="pointer-events-none col-start-1 row-start-1 justify-end overflow-hidden opacity-0 md:w-0 md:min-w-full transition-opacity group-hover/list-row:pointer-events-auto group-hover/list-row:opacity-100 group-focus-within/list-row:pointer-events-auto group-focus-within/list-row:opacity-100 has-data-[state=open]:pointer-events-auto has-data-[state=open]:opacity-100 max-md:pointer-events-auto max-md:max-w-full max-md:opacity-100"
          testId={`task-history-prs-${props.epicId}`}
          openPrInApp={null}
        />
      ) : null}
    </span>
  );
}

function HistoryOpenBadge(props: {
  readonly epicId: string;
  readonly isOpen: boolean;
}): ReactNode {
  if (!props.isOpen) return null;
  return (
    <span
      data-testid={`task-history-open-${props.epicId}`}
      className="shrink-0 text-ui-xs text-muted-foreground"
    >
      In a tab
    </span>
  );
}

/** Pin or unpin from the menu; left out where the row cannot be pinned. */
function HistoryPinMenuItem(props: {
  readonly item: HistoryItem;
  readonly isPending: boolean;
  readonly onSetPinned: (epicId: string, pinned: boolean) => void;
  readonly onChosen: () => void;
}): ReactNode {
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const localHomePinSupported = useHistoryRowLocalHomePinSupported(props.item);
  if (
    props.item.taskType === "phase" ||
    historyPinUnavailableReason(
      props.item,
      cloudAuthorized,
      localHomePinSupported,
    ) !== null
  ) {
    return null;
  }
  return (
    <ContextMenuItem
      disabled={props.isPending}
      onSelect={() => {
        props.onChosen();
        props.onSetPinned(props.item.epicId, !props.item.isPinned);
      }}
      data-testid="epics-list-row-pin-menu"
    >
      {props.item.isPinned ? <PinOff /> : <Pin />}
      {props.item.isPinned ? "Unpin" : "Pin"}
    </ContextMenuItem>
  );
}

function HistoryPinControl(props: {
  readonly item: HistoryItem;
  readonly isPending: boolean;
  readonly selectionMode: boolean;
  readonly alwaysVisible: boolean;
  readonly onSetPinned: (epicId: string, pinned: boolean) => void;
}): ReactNode {
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const localHomePinSupported = useHistoryRowLocalHomePinSupported(props.item);
  if (props.selectionMode || props.item.taskType === "phase") return null;
  const displayTitle = historyItemDisplayTitle(props.item);
  const unavailableReason = historyPinUnavailableReason(
    props.item,
    cloudAuthorized,
    localHomePinSupported,
  );
  const pinUnavailable = unavailableReason !== null;
  const label = historyPinControlLabel({
    displayTitle,
    unavailableReason,
    isPinned: props.item.isPinned,
  });
  const unavailableTooltip =
    unavailableReason === null
      ? null
      : historyPinUnavailableTooltip(unavailableReason);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={props.item.isPinned}
          data-testid="epics-list-row-pin"
          data-local-home-pin-unavailable={pinUnavailable || undefined}
          aria-disabled={pinUnavailable || undefined}
          disabled={props.isPending}
          className={cn(
            "pointer-events-auto flex size-5 shrink-0 items-center justify-center rounded-sm outline-none transition-[color,opacity] hover:bg-foreground/5 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait",
            historyPinClassName({
              pinUnavailable,
              isPinned: props.item.isPinned,
              alwaysVisible: props.alwaysVisible,
            }),
          )}
          onClick={() => {
            if (pinUnavailable) return;
            props.onSetPinned(props.item.epicId, !props.item.isPinned);
          }}
        >
          <Pin
            className={cn("size-3.5", props.item.isPinned && "fill-current")}
          />
        </button>
      </TooltipTrigger>
      <TooltipContent>{unavailableTooltip ?? label}</TooltipContent>
    </Tooltip>
  );
}

function historyPinClassName(args: {
  readonly pinUnavailable: boolean;
  readonly isPinned: boolean;
  readonly alwaysVisible: boolean;
}): string {
  if (args.pinUnavailable) {
    return "cursor-default text-muted-foreground opacity-40";
  }
  if (args.isPinned) return "text-primary opacity-100 active:press-scrim";
  if (args.alwaysVisible) {
    return "text-muted-foreground opacity-100 active:press-scrim";
  }
  return "text-muted-foreground opacity-0 group-hover/list-row:opacity-100 group-focus-within/list-row:opacity-100 pointer-coarse:opacity-100 active:press-scrim";
}

function HistoryRowStatusSlot(props: {
  readonly id: string;
  readonly rowFocusSession: number | null;
  readonly children: ReactNode;
}): ReactNode {
  const focusHold = useStatusGlyphFocusHold(props.rowFocusSession);
  const forwardClickToRow = useCallback(
    (event: React.MouseEvent<HTMLSpanElement>) => {
      if (event.type === "auxclick" && event.button !== 1) return;
      const target = event.currentTarget
        .closest("li")
        ?.querySelector<HTMLElement>(ROW_TARGET_SELECTOR);
      if (target === null || target === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      target.dispatchEvent(
        new MouseEvent(event.type, {
          bubbles: true,
          cancelable: true,
          button: event.button,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
        }),
      );
    },
    [],
  );
  return (
    <StatusGlyphFocusContext.Provider value={focusHold}>
      <span
        id={props.id}
        role="presentation"
        className="pointer-events-auto inline-flex shrink-0 items-center empty:hidden"
        data-testid="epics-list-row-status-slot"
        onClick={forwardClickToRow}
        onAuxClick={forwardClickToRow}
      >
        {props.children}
      </span>
    </StatusGlyphFocusContext.Provider>
  );
}

function historyRowContentClassName(
  hasSweepControl: boolean,
  hasMenuButton: boolean,
): string {
  return cn(
    "pointer-events-none relative z-10 flex items-center justify-between gap-3 p-3 text-ui-sm max-md:pr-12 pointer-coarse:pr-12",
    "max-md:flex-wrap max-md:gap-y-1",
    hasSweepControl && "max-md:pr-20 pointer-coarse:pr-20",
    hasMenuButton && "md:pointer-fine:pr-12",
  );
}

/** Organization edits go with the row's other actions while it is being deleted. */
function organizationCanEdit(canEdit: boolean, isDeleting: boolean): boolean {
  return canEdit && !isDeleting;
}

/**
 * What sits at the row's trailing edge: its sweep and delete controls at rest,
 * and the delete's progress in their place while the task is being deleted.
 */
function HistoryRowTrailingControls(props: {
  readonly isDeleting: boolean;
  readonly displayTitle: string;
  readonly sweepControl: ReactNode;
  readonly deleteControl: ReactNode;
}): ReactNode {
  if (!props.isDeleting) {
    return (
      <>
        {props.sweepControl}
        {props.deleteControl}
      </>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="absolute right-2 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center text-muted-foreground">
          <HistoryRowDeletingIndicator
            displayTitle={props.displayTitle}
            className="inline-flex items-center"
          />
        </span>
      </TooltipTrigger>
      <TooltipContent>{DELETE_IN_FLIGHT_TOOLTIP}</TooltipContent>
    </Tooltip>
  );
}

function historyRowCardClassName(args: {
  readonly selectionDisabled: boolean;
  readonly selectedForDelete: boolean;
  readonly isDeleting: boolean;
}): string {
  return cn(
    "group relative min-w-0 flex-1 rounded-md transition-colors hover:bg-accent/40 hover:inset-ring hover:inset-ring-row-cue data-[state=open]:bg-accent/40 data-[state=open]:inset-ring data-[state=open]:inset-ring-row-cue active:press-scrim pointer-coarse:touch-chrome",
    args.selectionDisabled && "opacity-50",
    args.selectedForDelete && "bg-accent/40 ring-1 ring-inset ring-primary/40",
    args.isDeleting &&
      "opacity-60 hover:bg-transparent hover:inset-ring-transparent",
  );
}

/** The owning team's chip on a team's task, nothing otherwise. */
function HistoryTeamChip(props: {
  readonly teamId: string | null | undefined;
}): ReactNode {
  if (props.teamId === null || props.teamId === undefined) return null;
  return <TeamTaskChip teamId={props.teamId} />;
}

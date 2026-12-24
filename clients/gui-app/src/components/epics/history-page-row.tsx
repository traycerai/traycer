import {
  memo,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Check } from "lucide-react";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import {
  historyRowTimeMs,
  type HistoryItem,
  type HistorySortOption,
} from "@/components/home/data/home-page.data";
import { HistoryRowKindIcon } from "@/components/epics/epics-list-shared";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";
import { HistoryMatchText } from "@/components/epics/history-match-text";
import { HistoryRowActions } from "@/components/epics/history-row-actions";
import { historyRowDeletingAttributes } from "@/components/epics/history-row-deleting-attributes";
import {
  DELETE_IN_FLIGHT_TOOLTIP,
  HistoryRowDeletingIndicator,
} from "@/components/epics/history-row-deleting-indicator";
import {
  historyItemIsOrganizable,
  historyRepoName,
  historySearchMatch,
  type HistorySearchMatch,
} from "@/components/epics/history-row-facts";
import { HistoryRowLink } from "@/components/epics/history-row-link";
import { HistoryRowMarks } from "@/components/epics/history-row-marks";
import { HistoryRowMenuItems } from "@/components/epics/history-row-menu";
import { useHistoryTitleRename } from "@/components/epics/history-title-rename";
import { namesHostOutsideSurface } from "@/components/epics/sweep-host-model";
import { ROW_TARGET_SELECTOR } from "@/components/epics/use-history-list-keyboard-nav";
import { type HistoryNewWindowFlow } from "@/components/epics/use-history-open-in-new-window";
import {
  useHistoryRowRights,
  type HistoryRowRights,
} from "@/components/epics/use-history-row";
import {
  ROW_TARGET_OWN_TOOLTIP_ATTRIBUTE,
  useHistoryRowFocusSession,
} from "@/components/epics/use-history-row-focus-session";
import { HistoryRowLabel } from "@/components/organization/organization-metadata";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

interface HistoryPageRowProps {
  readonly item: HistoryItem;
  readonly sort: HistorySortOption;
  readonly query: string;
  /** The labels History is filtered to; a row names one of them first. */
  readonly labelNames: ReadonlyArray<string>;
  readonly selectionMode: boolean;
  readonly isSelected: boolean;
  /** Whether Tab lands on this row: the list is one stop. */
  readonly tabStop: boolean;
  readonly onFocusRow: (id: string) => void;
  /** The keyboard is on this row, or its menu is open: do not fold it away. */
  readonly onKeepRow: (epicId: string) => void;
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
  /** The host `worktrees` was listed from; see `EpicsListBodyProps`. */
  readonly surfaceHostId: string | null;
  readonly isOpen: boolean;
  readonly onRowKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}

/** One task on History's page; the picker and Current tasks draw `HistoryTaskRow`. */
export const HistoryPageRow = memo(function HistoryPageRow(
  props: HistoryPageRowProps,
) {
  const { item, isOpen, selectionMode, onFocusRow, onKeepRow, onRowKeyDown } =
    props;
  const title = historyItemDisplayTitle(item);
  const marksId = useId();
  const matchId = useId();
  const rowRef = useRef<HTMLLIElement>(null);
  const [reached, setReached] = useState(false);
  const focus = useHistoryRowFocusSession();
  const rights = useHistoryRowRights(item);
  const isDeleting = rights.isDeleteInFlight;
  const isChecked = props.isSelected && rights.canDeleteItem;
  const canEditLabels =
    rights.canEditTitle && !isDeleting && historyItemIsOrganizable(item);
  const rename = useHistoryRowRename(item, rights.canEditTitle, rowRef);
  const menu = useHistoryRowMenuFocus(rowRef);
  const match = historySearchMatch(item, props.query);
  const toggleSelection = () => {
    if (rights.canDeleteItem) props.onToggleSelection(item.epicId);
  };
  const card = (
    <div
      data-testid="epics-list-row-card"
      {...historyRowDeletingAttributes(isDeleting)}
      onPointerDown={focus.handlers.onPointerDown}
      onPointerEnter={() => setReached(true)}
      onFocus={(event) => {
        focus.handlers.onFocus(event);
        setReached(true);
        onFocusRow(item.id);
        // Not after a press: the fold would move what is under the pointer.
        if (event.target.matches(":focus-visible")) onKeepRow(item.epicId);
      }}
      onBlur={focus.handlers.onBlur}
      className={historyRowCardClassName({
        menuOpen: menu.isOpen,
        selecting: selectionMode,
        isSelected: props.isSelected,
        rights,
      })}
    >
      {selectionMode ? (
        <HistoryRowSelectTarget
          title={title}
          describedBy={marksId}
          checked={isChecked}
          unavailable={
            rights.canDeleteItem ? null : rights.deleteDisabledTooltip
          }
          tabStop={props.tabStop}
          onToggle={toggleSelection}
          onKeyDown={onRowKeyDown}
        />
      ) : (
        <HistoryRowLink
          item={item}
          isOpen={isOpen}
          isDeleting={isDeleting}
          describedBy={match === null ? marksId : `${marksId} ${matchId}`}
          tabStop={props.tabStop}
          onSelectEpic={props.onSelectEpic}
          onOpenItem={props.onOpenItem}
          onToggleSelection={toggleSelection}
          onKeyDown={onRowKeyDown}
        />
      )}
      <div
        className={cn(
          "pointer-events-none relative z-10 flex min-h-10 min-w-0 items-center gap-2.5 px-2 text-ui-sm",
          // Room for the match under a row that is still level with its title.
          match !== null &&
            "@max-[700px]/history-list:min-h-14 @max-[700px]/history-list:pb-4.5",
        )}
      >
        {selectionMode ? <HistoryRowCheckbox checked={isChecked} /> : null}
        <HistoryRowKindIcon item={item} />
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {rename.input ?? (
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate font-medium text-foreground">
                <HistoryMatchText text={title} query={props.query} />
              </span>
              <HistoryRowMarks
                id={marksId}
                item={item}
                isOpen={isOpen}
                reached={reached}
                focusSession={focus.session}
              />
            </span>
          )}
          <HistoryRowMatch
            id={matchId}
            match={match}
            query={props.query}
            selecting={selectionMode}
          />
        </div>
        <span className="flex shrink-0 items-center justify-end @min-[700px]/history-list:min-w-[min(17%,7.5rem)]">
          {isDeleting ? null : (
            <HistoryRowRepo
              repos={item.linkedRepos}
              actionsShown={menu.isOpen}
              selectionMode={selectionMode}
            />
          )}
          <HistoryRowTrailing
            isDeleting={isDeleting}
            title={title}
            actions={
              selectionMode ? null : (
                <HistoryRowActions
                  item={item}
                  rights={rights}
                  worktrees={props.worktrees}
                  isPinPending={props.isPinPending}
                  menuOpen={menu.isOpen}
                  onSetPinned={props.onSetPinned}
                  onRequestDelete={props.onRequestDelete}
                  onKeyDown={onRowKeyDown}
                />
              )
            }
          />
        </span>
        <span className="flex w-[22%] max-w-32 shrink-0">
          <HistoryRowLabel
            taskId={item.epicId}
            canEdit={canEditLabels}
            fallback={item.organization}
            filteredNames={props.labelNames}
            inert={selectionMode}
          />
        </span>
        <HistoryRowTime timeMs={historyRowTimeMs(item, props.sort)} />
      </div>
    </div>
  );
  return (
    <li
      ref={rowRef}
      data-testid="epics-list-row"
      data-history-row=""
      data-pinned={item.isPinned}
      className="group/list-row isolate [&_[data-history-row-target]]:scroll-mt-10"
    >
      <ContextMenu
        onOpenChange={(open) => {
          menu.onOpenChange(open);
          if (open) onKeepRow(item.epicId);
        }}
      >
        <ContextMenuTrigger asChild disabled={selectionMode || isDeleting}>
          {card}
        </ContextMenuTrigger>
        <ContextMenuContent onCloseAutoFocus={menu.onCloseAutoFocus}>
          <HistoryRowMenuItems
            item={item}
            rights={rights}
            isOpen={isOpen}
            isRenameBlocked={rename.isBlocked}
            isPinPending={props.isPinPending}
            onRename={rename.start}
            onSelect={toggleSelection}
            onSetPinned={props.onSetPinned}
            onOpenInNewWindow={
              props.openInNewWindowAvailable
                ? menu.afterClose(() => props.onOpenInNewWindow(item))
                : null
            }
            onSweep={
              canSweepHistoryRow(props)
                ? menu.afterClose(() => props.onRequestSweep(item.epicId))
                : null
            }
            onDelete={menu.afterClose(() =>
              props.onRequestDelete([item.epicId]),
            )}
          />
        </ContextMenuContent>
      </ContextMenu>
    </li>
  );
});

/** Where a search found the task, on a line of its own in a narrow list. */
function HistoryRowMatch(props: {
  readonly id: string;
  readonly match: HistorySearchMatch | null;
  readonly query: string;
  readonly selecting: boolean;
}): ReactNode {
  const { match } = props;
  if (match === null) return null;
  return (
    <span
      id={props.id}
      data-testid="epics-list-row-match"
      className={cn(
        "min-w-0 shrink-4 truncate text-ui-xs text-muted-foreground @max-[700px]/history-list:absolute @max-[700px]/history-list:right-15 @max-[700px]/history-list:bottom-1 @max-[700px]/history-list:leading-4",
        props.selecting
          ? "@max-[700px]/history-list:left-15"
          : "@max-[700px]/history-list:left-8.5",
      )}
    >
      {match.field} <HistoryMatchText text={match.text} query={props.query} />
    </span>
  );
}

/**
 * Offered for any worktree this host lists for the task, or a chat on a machine
 * it does not list: the dialog asks which host and proves each worktree
 * itself, so the row only hints that there is something to sweep.
 */
function canSweepHistoryRow(
  row: Pick<HistoryPageRowProps, "item" | "worktrees" | "surfaceHostId">,
): boolean {
  return (
    row.item.taskType !== "phase" &&
    (row.worktrees.length > 0 ||
      namesHostOutsideSurface({
        hostIds: row.item.chatHostIds,
        surfaceHostId: row.surfaceHostId,
      }))
  );
}

function historyRowCardClassName(row: {
  readonly menuOpen: boolean;
  readonly selecting: boolean;
  readonly isSelected: boolean;
  readonly rights: HistoryRowRights;
}): string {
  return cn(
    "relative min-w-0 rounded-md transition-colors hover:bg-foreground/5 pointer-coarse:touch-chrome",
    row.menuOpen && "bg-foreground/5",
    row.selecting && row.isSelected && "bg-foreground/8",
    row.selecting && !row.rights.canDeleteItem && "opacity-50",
    row.rights.isDeleteInFlight && "opacity-60 hover:bg-transparent",
  );
}

function focusRowTarget(row: HTMLElement | null): void {
  row?.querySelector<HTMLElement>(ROW_TARGET_SELECTOR)?.focus();
}

/** The title's inline editor. Enter and Escape give the keyboard back to the row. */
function useHistoryRowRename(
  item: HistoryItem,
  canEdit: boolean,
  rowRef: RefObject<HTMLLIElement | null>,
): {
  readonly input: ReactNode;
  readonly isBlocked: boolean;
  readonly start: () => void;
} {
  const { isEditing, startEditing, inputProps, titleBusy } =
    useHistoryTitleRename(item, canEdit);
  const endedByKeyRef = useRef(false);
  useLayoutEffect(() => {
    if (isEditing || !endedByKeyRef.current) return;
    endedByKeyRef.current = false;
    focusRowTarget(rowRef.current);
  }, [isEditing, rowRef]);
  return {
    isBlocked: titleBusy,
    start: startEditing,
    input: isEditing ? (
      <input
        {...inputProps}
        onKeyDown={(event) => {
          inputProps.onKeyDown(event);
          // The editor claims only the keys that end it.
          endedByKeyRef.current = event.defaultPrevented;
        }}
        type="text"
        aria-label={`Rename ${historyItemDisplayTitle(item)}`}
        data-testid="epics-list-row-title-input"
        className="pointer-events-auto w-full min-w-0 flex-1 rounded border border-input bg-background/90 px-1.5 py-0.5 font-medium text-foreground outline-none focus:border-ring/70 focus-visible:ring-0"
      />
    ) : null,
  };
}

/** Whether the row's menu is open, and where focus goes when it closes. */
function useHistoryRowMenuFocus(rowRef: RefObject<HTMLLIElement | null>): {
  readonly isOpen: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCloseAutoFocus: (event: Event) => void;
  /**
   * For an action that opens a dialog: runs it once the menu has given focus
   * back. The dialog returns focus to what held it as it opened, and a menu
   * item is gone by then.
   */
  readonly afterClose: (action: () => void) => () => void;
} {
  const [isOpen, setIsOpen] = useState(false);
  const openerRef = useRef<HTMLElement | null>(null);
  const actionRef = useRef<(() => void) | null>(null);
  return {
    isOpen,
    afterClose: (action) => () => {
      actionRef.current = action;
    },
    onOpenChange: (open) => {
      setIsOpen(open);
      if (!open) return;
      actionRef.current = null;
      const active = document.activeElement;
      openerRef.current =
        active instanceof HTMLElement && rowRef.current?.contains(active)
          ? active
          : null;
    },
    onCloseAutoFocus: (event) => {
      event.preventDefault();
      const opener = openerRef.current;
      const action = actionRef.current;
      openerRef.current = null;
      actionRef.current = null;
      // The chosen action may have moved focus itself, to the title's editor
      // or a dialog; a right click never had any to give back.
      if (opener !== null && document.activeElement === document.body) {
        if (opener.isConnected) opener.focus();
        else focusRowTarget(rowRef.current);
      }
      action?.();
    },
  };
}

/** The row as one checkbox, while tasks are being selected. */
function HistoryRowSelectTarget(props: {
  readonly title: string;
  readonly describedBy: string;
  readonly checked: boolean;
  /** Why the task cannot be selected, or null. */
  readonly unavailable: string | null;
  readonly tabStop: boolean;
  readonly onToggle: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}): ReactNode {
  const off = props.unavailable !== null;
  return (
    <TooltipWrapper
      label={props.unavailable}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={props.checked}
        aria-disabled={off || undefined}
        aria-label={`Select ${props.title}`}
        aria-describedby={props.describedBy}
        tabIndex={props.tabStop ? 0 : -1}
        data-testid="epics-list-row-select"
        data-history-row-target=""
        {...(off ? { [ROW_TARGET_OWN_TOOLTIP_ATTRIBUTE]: "" } : {})}
        className={cn(
          "absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
          off && "cursor-not-allowed",
        )}
        onClick={props.onToggle}
        onKeyDown={props.onKeyDown}
      />
    </TooltipWrapper>
  );
}

/** Drawn only: the whole row is the checkbox a press or a screen reader finds. */
function HistoryRowCheckbox(props: { readonly checked: boolean }): ReactNode {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded-sm border",
        props.checked
          ? "border-primary bg-primary text-primary-foreground"
          : "border-muted-foreground",
      )}
    >
      {props.checked ? <Check className="size-3" /> : null}
    </span>
  );
}

function HistoryRowRepo(props: {
  readonly repos: ReadonlyArray<string>;
  readonly actionsShown: boolean;
  readonly selectionMode: boolean;
}): ReactNode {
  if (props.repos.length === 0 || props.actionsShown) return null;
  return (
    <span
      className={cn(
        "hidden min-w-0 flex-1 gap-1 text-ui-xs text-muted-foreground @min-[700px]/history-list:flex",
        !props.selectionMode &&
          "@min-[700px]/history-list:group-hover/list-row:hidden @min-[700px]/history-list:group-has-[:focus-visible]/list-row:hidden",
      )}
    >
      <span className="truncate">{historyRepoName(props.repos[0])}</span>
      {props.repos.length > 1 ? (
        <span className="shrink-0">+{props.repos.length - 1}</span>
      ) : null}
    </span>
  );
}

/** The row's actions, or the delete in progress that takes their place. */
function HistoryRowTrailing(props: {
  readonly isDeleting: boolean;
  readonly title: string;
  readonly actions: ReactNode;
}): ReactNode {
  if (!props.isDeleting) return props.actions;
  return (
    <TooltipWrapper
      label={DELETE_IN_FLIGHT_TOOLTIP}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span className="pointer-events-auto inline-flex size-7 items-center justify-center text-muted-foreground">
        <HistoryRowDeletingIndicator
          displayTitle={props.title}
          className="inline-flex items-center"
        />
      </span>
    </TooltipWrapper>
  );
}

function HistoryRowTime(props: { readonly timeMs: number }): ReactNode {
  const label = useCompactRelativeTime(props.timeMs);
  return (
    <time
      dateTime={new Date(props.timeMs).toISOString()}
      className="w-[13%] max-w-20 min-w-fit shrink-0 text-end text-ui-xs whitespace-nowrap text-muted-foreground tabular-nums"
    >
      {label}
    </time>
  );
}

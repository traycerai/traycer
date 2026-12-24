import {
  memo,
  useCallback,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Link } from "@tanstack/react-router";
import {
  historyRowDeletingAttributes,
  historyRowDeletingLinkProps,
} from "@/components/epics/history-row-deleting-attributes";
import { HistoryRowDeletingIndicator } from "@/components/epics/history-row-deleting-indicator";
import { useIsEpicDeleteInFlight } from "@/hooks/epic/use-epic-batch-delete-mutation";
import { Check } from "lucide-react";
import {
  canDeleteHistoryItem,
  canEditHistoryItemTitle,
  historyRowTimeMs,
  type HistoryItem,
  type HistorySortOption,
} from "@/components/home/data/home-page.data";
import { HistoryRowLeadingIcon } from "@/components/epics/epics-list-shared";
import {
  historyRowProvenance,
  historyRowProvenanceLabel,
} from "@/components/epics/history-row-provenance";
import {
  historyPinUnavailableReason,
  type HistoryPinUnavailableReason,
} from "@/components/epics/history-pin-availability";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";
import {
  historyRepoName,
  historyRowLabel,
  historySearchMatch,
  splitAtMatch,
  type HistorySearchMatch,
} from "@/components/epics/history-row-facts";
import { MobileHistoryRowMenu } from "@/components/epics/mobile/mobile-history-row-menu";
import { MobileHistoryRowTray } from "@/components/epics/mobile/mobile-history-row-tray";
import { OrganizationDot } from "@/components/organization/organization-metadata";
import {
  useOrganization,
  useTaskOrganization,
} from "@/hooks/organization/organization-context";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  useRowSwipeTray,
  type RowSwipeTray,
} from "@/components/epics/mobile/use-row-swipe-tray";
import { useLongPress } from "@/hooks/ui/use-long-press";
import { useHistoryTitleRename } from "@/components/epics/history-title-rename";
import { useHistoryRowLocalHomePinSupported } from "@/hooks/epic/use-epic-pin-local-home-support";
import type { InlineRenameInputProps } from "@/hooks/ui/use-inline-rename";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { cn } from "@/lib/utils";

export interface MobileHistoryRowProps {
  readonly item: HistoryItem;
  readonly sort: HistorySortOption;
  /** What History is filtered and searched by, which the row points out. */
  readonly filteredLabels: ReadonlyArray<string>;
  readonly query: string;
  readonly selectionMode: boolean;
  readonly isSelected: boolean;
  readonly isTrayOpen: boolean;
  readonly isPinPending: boolean;
  readonly onTrayOpenChange: (epicId: string, open: boolean) => void;
  readonly onMenuOpen: (id: string) => void;
  readonly onToggleSelection: (id: string) => void;
  readonly onRequestDelete: (ids: ReadonlyArray<string>) => void;
  readonly onSetPinned: (epicId: string, pinned: boolean) => void;
  readonly onOpen: (item: HistoryItem) => void;
}

/**
 * One task in the phone list: its title over its label, repository and whether
 * it is shared, with its time at the end.
 *
 * The row carries three touch gestures and they are deliberately layered so
 * only one can ever win. A tap opens the task. A swipe left uncovers More and
 * Delete - never acting on its own. A press-and-hold enters selection mode
 * with this row already checked.
 *
 * The recognizers cancel each other rather than vote: the swipe cancels a
 * pending hold the moment it declares an axis, and swallows the click the
 * browser synthesises after it. The click after a hold can land anywhere, so
 * `MobileHistory` swallows that one.
 */
export const MobileHistoryRow = memo(function MobileHistoryRow(
  props: MobileHistoryRowProps,
): ReactNode {
  const {
    item,
    selectionMode,
    isSelected,
    isTrayOpen,
    isPinPending,
    onTrayOpenChange,
    onToggleSelection,
    onRequestDelete,
    onSetPinned,
    onOpen,
  } = props;

  const displayTitle = historyItemDisplayTitle(item);
  const actions = useRowActions(item, selectionMode);
  const { canDelete, isDeleteInFlight } = actions;
  const linkTabId = useEpicCanvasStore(
    (s) => s.resolveTabIdForEpic(item.epicId) ?? item.epicId,
  );

  const {
    isEditing: isRenaming,
    startEditing: startRenaming,
    inputProps: renameInputProps,
    titleBusy,
  } = useHistoryTitleRename(item, actions.canRename);

  const setTrayOpen = useCallback(
    (open: boolean) => {
      onTrayOpenChange(item.epicId, open);
    },
    [item.epicId, onTrayOpenChange],
  );
  const isRowSelected = selectionMode && isSelected && canDelete;

  const longPress = useLongPress({
    // A row nobody may act on has nothing to select, so the hold would open a
    // mode with a permanently unchecked row in it.
    disabled: selectionMode || isRenaming || !canDelete,
    acceptsMouse: false,
    acceptsPen: false,
    onLongPress: () => {
      setTrayOpen(false);
      onToggleSelection(item.epicId);
    },
  });
  const swipe = useRowSwipeTray({
    actionCount: actions.count,
    isOpen: isTrayOpen,
    onOpenChange: setTrayOpen,
    disabled: actions.count === 0 || isRenaming,
    onDragStart: longPress.cancel,
  });

  const handlePointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    longPress.handlers.onPointerDown(event);
    swipe.handlers.onPointerDown(event);
  };
  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    longPress.handlers.onPointerMove(event);
    swipe.handlers.onPointerMove(event);
  };
  const handlePointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    longPress.handlers.onPointerUp(event);
    swipe.handlers.onPointerUp(event);
  };
  const handlePointerCancel = (event: ReactPointerEvent<HTMLElement>) => {
    longPress.handlers.onPointerCancel(event);
    swipe.handlers.onPointerCancel(event);
  };

  // The gutter checkbox and the card's overlay are disjoint subtrees - neither
  // contains the other - so a tap lands on exactly one of them and there is no
  // bubbling path that could toggle twice. They are also only ever the SAME
  // action: the overlay is a plain button in selection mode, never the router
  // Link, so "open" is unreachable from either while the mode is on.
  const handleToggleSelection = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    if (!canDelete) return;
    onToggleSelection(item.epicId);
  };

  // Bound to the overlay ITSELF, never to an ancestor. The overlay is a router
  // Link, and the router runs its own click handler on the anchor and
  // navigates from it - by the time a click reached a handler on the card it
  // would already have gone somewhere, taking the Phase migration route, the
  // tray-dismiss tap and the selection toggle with it. A handler supplied to
  // the Link runs first and `preventDefault()` here is what stands the router
  // down.
  const handleActivate = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    if (swipe.consumedTap()) return;
    if (selectionMode) {
      handleToggleSelection(event);
      return;
    }
    // While the tray is out the row itself is the way back: tapping it puts
    // the actions away rather than navigating past them.
    if (isTrayOpen) {
      swipe.close();
      return;
    }
    if (isDeleteInFlight) return;
    onOpen(item);
  };

  return (
    <li
      data-testid="epics-list-row"
      data-pinned={item.isPinned}
      data-tray-open={isTrayOpen && actions.count > 0 ? "true" : undefined}
      className="group/history-row flex items-stretch"
    >
      {selectionMode ? (
        <RowSelectionCheckbox
          displayTitle={displayTitle}
          isChecked={isRowSelected}
          canDelete={canDelete}
          onToggle={handleToggleSelection}
        />
      ) : null}
      <div className="relative min-w-0 flex-1">
        <div
          data-testid="epics-list-row-card"
          {...historyRowDeletingAttributes(isDeleteInFlight)}
          className={cn(
            // `pan-y` hands the vertical axis back to the list and keeps the
            // horizontal one here, which is what lets the swipe recognizer
            // read a drag without ever cancelling a scroll.
            "relative flex min-h-14 touch-pan-y items-center gap-2.5 rounded-md px-2 py-1.5 text-ui-sm",
            "active:press-scrim pointer-coarse:touch-chrome",
            isRowSelected && "bg-primary/10",
            isDeleteInFlight && "opacity-60",
          )}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
        >
          <RowActivationOverlay
            item={item}
            displayTitle={displayTitle}
            isPhase={item.taskType === "phase"}
            linkTabId={linkTabId}
            selectionMode={selectionMode}
            isRenaming={isRenaming}
            isDeleting={isDeleteInFlight}
            onActivate={handleActivate}
          />
          {selectionMode ? null : (
            <span className="pointer-events-none flex w-4 shrink-0 items-center justify-center">
              <HistoryRowLeadingIcon item={item} />
            </span>
          )}
          {isRenaming ? (
            <RowTitleInput
              displayTitle={displayTitle}
              inputProps={renameInputProps}
            />
          ) : (
            <RowText
              item={item}
              displayTitle={displayTitle}
              filteredLabels={props.filteredLabels}
              query={props.query}
              trayPx={swipe.offsetPx}
              isDragging={swipe.isDragging}
            />
          )}
          <RowTrailing
            displayTitle={displayTitle}
            timestampMs={historyRowTimeMs(item, props.sort)}
            isDeleting={isDeleteInFlight}
            isCovered={isRenaming || swipe.offsetPx > 0}
          />
        </div>
        {actions.count === 0 ? null : (
          <RowActions
            item={item}
            displayTitle={displayTitle}
            actions={actions}
            swipe={swipe}
            isRenaming={isRenaming}
            titleBusy={titleBusy}
            onMenuOpen={() => props.onMenuOpen(item.id)}
            onTogglePinned={() => {
              // The pin flips optimistically, so a second one landing inside
              // the mutation's window would toggle it straight back.
              if (isPinPending) return;
              onSetPinned(item.epicId, !item.isPinned);
            }}
            onRename={startRenaming}
            onSelect={() => onToggleSelection(item.epicId)}
            // Asks first: the confirm is what deletes.
            onDelete={() => onRequestDelete([item.epicId])}
          />
        )}
      </div>
    </li>
  );
});

interface RowActionRights {
  readonly isDeleteInFlight: boolean;
  readonly canDelete: boolean;
  readonly canRename: boolean;
  readonly pinUnavailableReason: HistoryPinUnavailableReason | null;
  /** The menu would hold at least one item. */
  readonly hasMenu: boolean;
  /** Actions the swipe uncovers; zero while tasks are being picked. */
  readonly count: number;
}

/**
 * What may be done to the task now. While its own deletion is in flight,
 * nothing: the confirm closes at kickoff, so the row is back on screen before
 * the host has answered, and shows the delete in progress instead.
 */
function useRowActions(
  item: HistoryItem,
  selectionMode: boolean,
): RowActionRights {
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const isDeleteInFlight = useIsEpicDeleteInFlight(item.epicId);
  const canDelete =
    canDeleteHistoryItem(item, cloudAuthorized) && !isDeleteInFlight;
  const canRename =
    canEditHistoryItemTitle(item, cloudAuthorized) && !isDeleteInFlight;
  const pinUnavailableReason = historyPinUnavailableReason(
    item,
    cloudAuthorized,
    useHistoryRowLocalHomePinSupported(item),
  );
  const hasMenu = pinUnavailableReason !== "phase" || canRename || canDelete;
  return {
    isDeleteInFlight,
    canDelete,
    canRename,
    pinUnavailableReason,
    hasMenu,
    count:
      selectionMode || isDeleteInFlight
        ? 0
        : Number(hasMenu) + Number(canDelete),
  };
}

/** The swipe's tray and the menu its More opens, which the "⋯" opens too. */
function RowActions(props: {
  readonly item: HistoryItem;
  readonly displayTitle: string;
  readonly actions: RowActionRights;
  readonly swipe: RowSwipeTray;
  readonly isRenaming: boolean;
  readonly titleBusy: boolean;
  readonly onMenuOpen: () => void;
  readonly onTogglePinned: () => void;
  readonly onRename: () => void;
  readonly onSelect: () => void;
  readonly onDelete: () => void;
}): ReactNode {
  const { actions, swipe } = props;
  // Where the menu was opened from is kept while it closes, so a Delete it
  // left to the tray does not appear on the way out.
  const [menu, setMenu] = useState({ open: false, fromTray: false });
  const changeMenu = (open: boolean, fromTray: boolean) => {
    setMenu({ open, fromTray });
    if (open) props.onMenuOpen();
    else swipe.close();
  };
  return (
    <>
      <MobileHistoryRowTray
        displayTitle={props.displayTitle}
        revealedPx={swipe.offsetPx}
        widthPx={swipe.trayWidthPx}
        isDragging={swipe.isDragging}
        onMore={actions.hasMenu ? () => changeMenu(true, true) : null}
        onDelete={
          actions.canDelete
            ? () => {
                swipe.close();
                props.onDelete();
              }
            : null
        }
      />
      {actions.hasMenu ? (
        <MobileHistoryRowMenu
          item={props.item}
          displayTitle={props.displayTitle}
          open={menu.open}
          onOpenChange={(open) => changeMenu(open, !open && menu.fromTray)}
          pinUnavailableReason={actions.pinUnavailableReason}
          canRename={actions.canRename}
          isRenaming={props.isRenaming}
          titleBusy={props.titleBusy}
          canSelect={actions.canDelete}
          onTogglePinned={props.onTogglePinned}
          onRename={props.onRename}
          onSelect={props.onSelect}
          onDelete={actions.canDelete && !menu.fromTray ? props.onDelete : null}
        />
      ) : null}
    </>
  );
}

/** The delete's progress while the task is being deleted, else its time. */
function RowTrailing(props: {
  readonly displayTitle: string;
  readonly timestampMs: number;
  readonly isDeleting: boolean;
  readonly isCovered: boolean;
}): ReactNode {
  if (props.isDeleting) {
    return (
      <HistoryRowDeletingIndicator
        displayTitle={props.displayTitle}
        className="relative inline-flex shrink-0 items-center text-muted-foreground"
      />
    );
  }
  if (props.isCovered) return null;
  return <RowTime timestampMs={props.timestampMs} />;
}

/** The field that renames the task, where its title was. */
function RowTitleInput(props: {
  readonly displayTitle: string;
  readonly inputProps: InlineRenameInputProps;
}): ReactNode {
  return (
    <input
      {...props.inputProps}
      type="text"
      aria-label={`Rename ${props.displayTitle}`}
      data-testid="epics-list-row-title-input"
      className="min-h-[44px] w-full min-w-0 flex-1 rounded border border-input bg-background/90 px-1.5 font-medium text-foreground outline-none focus:border-ring/70 focus-visible:ring-0"
    />
  );
}

/**
 * The row's two lines. Inert to pointers: the activation overlay is the only
 * thing a touch lands on. An open tray takes its width from the end of both
 * lines, so the start of the title stays readable beside it.
 */
function RowText(props: {
  readonly item: HistoryItem;
  readonly displayTitle: string;
  readonly filteredLabels: ReadonlyArray<string>;
  readonly query: string;
  readonly trayPx: number;
  readonly isDragging: boolean;
}): ReactNode {
  return (
    <span
      className={cn(
        "pointer-events-none relative mr-(--row-tray) flex min-w-0 flex-1 flex-col gap-0.5",
        !props.isDragging && "transition-[margin] duration-220",
      )}
      style={{ "--row-tray": `${props.trayPx}px` } as CSSProperties}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="truncate font-medium text-foreground">
          {props.displayTitle}
        </span>
      </span>
      <RowDetails
        item={props.item}
        filteredLabels={props.filteredLabels}
        query={props.query}
      />
    </span>
  );
}

/**
 * The second line: what the search found where the title doesn't show it, then
 * label, repository, whether it is shared, and what is wrong with the row's
 * copy if anything is. Only the names may be cut short.
 */
function RowDetails(props: {
  readonly item: HistoryItem;
  readonly filteredLabels: ReadonlyArray<string>;
  readonly query: string;
}): ReactNode {
  const { item, query } = props;
  const userId = useOrganization()?.userId ?? null;
  const organization = useTaskOrganization(item.epicId, item.organization);
  const label = historyRowLabel(
    organization?.labels ?? [],
    props.filteredLabels,
    userId,
  );
  const match = historySearchMatch(item, query);
  // The match names the repository already.
  const repo =
    match?.field === "Repository" ? undefined : item.linkedRepos.at(0);
  const provenance = historyRowProvenance(item);
  return (
    <span
      data-testid="epics-list-row-details"
      className="flex min-w-0 items-center gap-1.5 overflow-hidden text-ui-xs text-muted-foreground empty:hidden"
    >
      {match === null ? null : <RowMatch match={match} query={query} />}
      {label === null ? null : (
        <span className={DETAIL_CLASS}>
          <OrganizationDot color={label.label.color} />
          <span className="truncate">{label.label.name}</span>
          {label.others === 0 ? null : (
            <span className="shrink-0">+{label.others}</span>
          )}
        </span>
      )}
      {repo === undefined ? null : (
        <span className={DETAIL_CLASS}>
          <span className="truncate">{historyRepoName(repo)}</span>
          {item.linkedRepos.length === 1 ? null : (
            <span className="shrink-0">+{item.linkedRepos.length - 1}</span>
          )}
        </span>
      )}
      {item.ownership === "shared" ? (
        <span className={cn(DETAIL_CLASS, "shrink-0")}>Shared</span>
      ) : null}
      {provenance === null ? null : (
        <span
          data-testid={`epics-list-row-provenance-label-${provenance}`}
          className={cn(
            DETAIL_CLASS,
            "shrink-0",
            provenance === "preserved-orphan" && "text-destructive",
          )}
        >
          {historyRowProvenanceLabel(provenance)}
        </span>
      )}
    </span>
  );
}

function RowMatch(props: {
  readonly match: HistorySearchMatch;
  readonly query: string;
}): ReactNode {
  const { before, match, after } = splitAtMatch(props.match.text, props.query);
  return (
    <span className={DETAIL_CLASS}>
      <span className="truncate">
        {props.match.field} {before}
        <mark className="bg-transparent font-medium text-foreground">
          {match}
        </mark>
        {after}
      </span>
    </span>
  );
}

/** One fact of the second line, a dot between it and the one before. */
const DETAIL_CLASS =
  "flex min-w-0 items-center gap-1.5 not-first:before:content-['·']";

function RowTime(props: { readonly timestampMs: number }): ReactNode {
  return (
    <time
      dateTime={new Date(props.timestampMs).toISOString()}
      className="pointer-events-none relative shrink-0 text-ui-xs text-muted-foreground tabular-nums"
    >
      {useCompactRelativeTime(props.timestampMs)}
    </time>
  );
}

/**
 * The focusable, addressable surface over the row.
 *
 * A link rather than a bare click target so the row has a real destination -
 * focus ring, assistive-technology role, and a URL. The inert text lets taps
 * reach this one activation path. In selection mode it is a button instead,
 * because a link that never goes anywhere would announce a destination the tap
 * does not take.
 */
function RowActivationOverlay(props: {
  readonly item: HistoryItem;
  readonly displayTitle: string;
  readonly isPhase: boolean;
  readonly linkTabId: string;
  readonly selectionMode: boolean;
  readonly isRenaming: boolean;
  readonly isDeleting: boolean;
  readonly onActivate: (event: ReactMouseEvent<HTMLElement>) => void;
}): ReactNode {
  // An inline rename puts a real text field where the title was; an overlay
  // covering it would take every tap meant for the caret.
  if (props.isRenaming) return null;
  const overlayClassName =
    "absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50";
  if (props.selectionMode) {
    return (
      <button
        type="button"
        aria-label={`Toggle selection for ${props.displayTitle}`}
        className={overlayClassName}
        onClick={props.onActivate}
      />
    );
  }
  return (
    <Link
      to="/epics/$epicId/$tabId"
      params={{ epicId: props.item.epicId, tabId: props.linkTabId }}
      search={{
        focusedAt: undefined,
        focusArtifactId: undefined,
        focusAgentPublicId: undefined,
        focusThreadId: undefined,
        migrationSource: props.isPhase ? "phase" : undefined,
        focusPaneId: undefined,
        focusTileInstanceId: undefined,
      }}
      onClick={props.onActivate}
      aria-label={`Open task ${props.displayTitle}`}
      {...historyRowDeletingLinkProps(props.isDeleting)}
      className={overlayClassName}
    />
  );
}

/**
 * The row's place in a bulk selection.
 *
 * A full touch target rather than the 16px box it draws, with the box as an
 * inert child - the whole gutter is the control. Rows shifting right on
 * entering the mode is the platform's own behaviour and reads as the mode
 * announcing itself.
 */
function RowSelectionCheckbox(props: {
  readonly displayTitle: string;
  readonly isChecked: boolean;
  readonly canDelete: boolean;
  readonly onToggle: (event: ReactMouseEvent<HTMLElement>) => void;
}): ReactNode {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={props.isChecked}
      aria-disabled={!props.canDelete}
      aria-label={`Select ${props.displayTitle}`}
      data-testid="epics-list-row-select"
      className={cn(
        "flex size-[44px] shrink-0 self-center items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        // An `aria-disabled` control still matches `:active`, so the press has
        // to be suppressed explicitly or the row tints for a tap that does
        // nothing.
        props.canDelete ? "active:press-scrim" : "cursor-not-allowed",
      )}
      onClick={props.onToggle}
    >
      <span
        aria-hidden="true"
        className={cn(
          "flex size-4 items-center justify-center rounded-sm border transition-colors",
          props.canDelete ? "opacity-100" : "opacity-50",
          props.isChecked
            ? "border-primary bg-primary text-primary-foreground"
            : "border-border bg-background text-transparent",
        )}
      >
        <Check className="size-3" />
      </span>
    </button>
  );
}

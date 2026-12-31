import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";
import { historyRowDeletingLinkProps } from "@/components/epics/history-row-deleting-attributes";
import { openHistoryItemInBackground } from "@/components/epics/open-history-item-in-background";
import { useHistoryOpenItem } from "@/components/epics/use-history-open-item";
import { onMiddleClick } from "@/lib/dom/on-middle-click";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { cn } from "@/lib/utils";

/** The link covering a row: click opens, Ctrl/Cmd click selects, middle click opens behind. */
export function HistoryRowLink(props: {
  readonly item: HistoryItem;
  readonly isOpen: boolean;
  readonly isDeleting: boolean;
  readonly describedBy: string;
  /** False keeps the row out of the Tab order, for a list that is one stop. */
  readonly tabStop: boolean;
  readonly onSelectEpic: ((epicId: string) => void) | null;
  readonly onOpenItem: ((item: HistoryItem) => void) | null;
  readonly onToggleSelection: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}): ReactNode {
  const { item, isOpen, isDeleting, onToggleSelection } = props;
  const isPhase = item.taskType === "phase";
  const openHistoryItem = useHistoryOpenItem({
    onSelectEpic: props.onSelectEpic,
    onOpenItem: props.onOpenItem,
  });
  const linkTabId = useEpicCanvasStore(
    (s) => s.resolveTabIdForEpic(item.epicId) ?? item.epicId,
  );
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      onToggleSelection();
      return;
    }
    openHistoryItem(item);
  };
  // A middle button arrives as `auxclick`, never `click` (`on-middle-click.ts`),
  // and the app's convention for it is a background open (`tile-open/intent.ts`
  // maps `button === 1` to `background`). Without this the anchor's own
  // default ran instead - a window open the desktop shell denies. A phase has
  // no background open (see `HistoryOpenInBackgroundMenuItem`) and opens in
  // place.
  const openInBackground = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    if (isPhase) {
      openHistoryItem(item);
      return;
    }
    // The open is gated in `useHistoryOpenItem`; the background open is not.
    if (isDeleting) return;
    openHistoryItemInBackground(item, isOpen);
  };
  return (
    <Link
      aria-describedby={props.describedBy}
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
      onClick={open}
      onAuxClick={onMiddleClick(openInBackground)}
      onKeyDown={props.onKeyDown}
      aria-label={`Open task ${historyItemDisplayTitle(item)}`}
      {...historyRowDeletingLinkProps(isDeleting)}
      tabIndex={props.tabStop ? 0 : -1}
      data-history-row-target=""
      className={cn(
        "absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        isDeleting && "cursor-not-allowed",
      )}
    />
  );
}

import type { ReactNode } from "react";
import { MoreHorizontal, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * What a swipe uncovers: More and Delete, in the space the row's text gives up
 * at its trailing edge. A clip as wide as the swipe, so the two arrive under
 * the finger. Closed, it is inert: nothing in it can be focused or read out.
 */
export function MobileHistoryRowTray(props: {
  readonly displayTitle: string;
  readonly revealedPx: number;
  readonly widthPx: number;
  readonly isDragging: boolean;
  /** Null when the row has nothing to do besides deleting. */
  readonly onMore: (() => void) | null;
  readonly onDelete: (() => void) | null;
}): ReactNode {
  return (
    <div
      data-testid="epics-list-row-tray"
      inert={props.revealedPx === 0}
      className={cn(
        "absolute inset-y-0 right-0 z-10 overflow-hidden rounded-r-md",
        !props.isDragging && "transition-[width] duration-220",
      )}
      style={{ width: `${props.revealedPx}px` }}
    >
      <div
        className="flex h-full w-full items-stretch"
        style={{ minWidth: `${props.widthPx}px` }}
      >
        {props.onMore === null ? null : (
          <TrayButton
            word="More"
            icon={<MoreHorizontal className="size-4" />}
            label={`More actions for ${props.displayTitle}`}
            className="bg-foreground/10 text-foreground"
            onPress={props.onMore}
          />
        )}
        {props.onDelete === null ? null : (
          <TrayButton
            word="Delete"
            icon={<Trash2 className="size-4" />}
            label={`Delete ${props.displayTitle}`}
            className="bg-destructive text-destructive-foreground"
            onPress={props.onDelete}
          />
        )}
      </div>
    </div>
  );
}

function TrayButton(props: {
  readonly word: string;
  readonly icon: ReactNode;
  readonly label: string;
  readonly className: string;
  readonly onPress: () => void;
}): ReactNode {
  return (
    <button
      type="button"
      aria-label={props.label}
      className={cn(
        "flex min-w-0 flex-1 flex-col items-center justify-center gap-1 text-ui-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset active:press-scrim",
        props.className,
      )}
      onClick={props.onPress}
    >
      {props.icon}
      {props.word}
    </button>
  );
}

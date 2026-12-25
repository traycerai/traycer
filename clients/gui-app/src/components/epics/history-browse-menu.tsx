import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { HistoryBrowseList } from "@/components/epics/history-browse-list";
import type { HistoryFilterSection } from "@/components/epics/history-filter-sections";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";

export interface HistoryBrowseMenuProps {
  readonly section: HistoryFilterSection;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The "Browse all" button. Focus returns to it. */
  readonly trigger: RefObject<HTMLElement | null>;
  /** The section in the sidebar. The menu opens beside it, level with its top. */
  readonly anchor: RefObject<HTMLElement | null>;
  /** The History frame. The menu stays inside it. */
  readonly frame: HTMLElement | null;
}

/** One section's whole list, floating beside the sidebar. */
export function HistoryBrowseMenu(props: HistoryBrowseMenuProps): ReactNode {
  const { section, open, onOpenChange, trigger, anchor } = props;
  const leftForElsewhere = useRef(false);
  // A narrowed frame hides the sidebar, and leaves nothing to sit beside.
  useEffect(() => {
    const beside = anchor.current;
    if (!open || beside === null) return;
    const observer = new ResizeObserver(() => {
      if (beside.getClientRects().length === 0) onOpenChange(false);
    });
    observer.observe(beside);
    return () => observer.disconnect();
  }, [anchor, onOpenChange, open]);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        aria-label={section.heading}
        layout="panel"
        // History opens in a modal dialog too, which takes focus back from
        // anything outside it.
        container={props.frame}
        side="right"
        align="start"
        // Clears the sidebar's own padding and edge.
        sideOffset={12}
        collisionBoundary={props.frame}
        collisionPadding={8}
        sticky="always"
        // The fallback caps the first frame, before the popover knows its room:
        // uncapped, the list would be tall enough to mount every row.
        className="max-h-[min(31.25rem,var(--radix-popover-content-available-height,31.25rem))] w-96 max-w-(--radix-popover-content-available-width)"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          const { target } = event;
          // The button toggles the menu itself.
          if (target instanceof Node && trigger.current?.contains(target))
            event.preventDefault();
          else leftForElsewhere.current = true;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!leftForElsewhere.current)
            trigger.current?.focus({ preventScroll: true });
          leftForElsewhere.current = false;
        }}
      >
        <HistoryBrowseList
          section={section}
          leave="close"
          onLeave={() => onOpenChange(false)}
        />
      </PopoverContent>
    </Popover>
  );
}

/** The same list over the narrow window's drawer, filling its nearest positioned box. */
export function HistoryBrowseCover(props: {
  readonly section: HistoryFilterSection;
  readonly trigger: RefObject<HTMLElement | null>;
  readonly onBack: () => void;
}): ReactNode {
  const { section, trigger, onBack } = props;
  useEffect(() => {
    const button = trigger.current;
    return () => button?.focus({ preventScroll: true });
  }, [trigger]);
  return (
    <div
      role="dialog"
      aria-label={section.heading}
      className="absolute inset-0 z-10 flex flex-col bg-popover text-popover-foreground"
    >
      <HistoryBrowseList section={section} leave="back" onLeave={onBack} />
    </div>
  );
}

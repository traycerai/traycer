import { useEffect, useState, type ReactNode } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import { HistoryFilterList } from "@/components/epics/history-filter-list";
import type { HistoryFilterSection } from "@/components/epics/history-filter-sections";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetClose,
  SheetRegionContent,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

/** The frame width the sidebar shows from: `@min-[860px]/history`. */
const SIDEBAR_FRAME_PX = 860;

/** The sidebar's filters behind a button, where the frame has no room for it. */
export function HistoryFilterDrawer(props: {
  /** The History frame, which the drawer covers the left of. */
  readonly frame: HTMLElement | null;
  readonly sections: ReadonlyArray<HistoryFilterSection>;
  /** How many filters are on. */
  readonly count: number;
  readonly onClear: () => void;
}): ReactNode {
  const { count, frame } = props;
  const [open, setOpen] = useState(false);
  // The sidebar takes over once the frame has room for it.
  useEffect(() => {
    if (!open || frame === null) return;
    const observer = new ResizeObserver(() => {
      if (frame.clientWidth >= SIDEBAR_FRAME_PX) setOpen(false);
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [frame, open]);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="default"
          aria-label={count === 0 ? "Filters" : `Filters, ${count} on`}
        >
          <SlidersHorizontal />
          Filters
          {count === 0 ? null : (
            <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-badge leading-4 text-primary-foreground">
              {count}
            </span>
          )}
        </Button>
      </SheetTrigger>
      <SheetRegionContent
        container={frame}
        aria-describedby={undefined}
        data-testid="history-filter-drawer"
      >
        <div className="flex shrink-0 items-center gap-1 px-4 py-2.5">
          <SheetTitle className="min-w-0 flex-1">Filters</SheetTitle>
          {count === 0 ? null : (
            <Button
              type="button"
              variant="muted"
              size="sm"
              onClick={props.onClear}
            >
              Clear filters
            </Button>
          )}
          <SheetClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Close filters"
            >
              <X />
            </Button>
          </SheetClose>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          <HistoryFilterList sections={props.sections} />
        </div>
      </SheetRegionContent>
    </Sheet>
  );
}

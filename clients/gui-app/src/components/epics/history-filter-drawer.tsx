import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import { HistoryBrowseCover } from "@/components/epics/history-browse-menu";
import { HistoryFilterList } from "@/components/epics/history-filter-list";
import type {
  HistoryFilterGroup,
  HistoryFilterSection,
} from "@/components/epics/history-filter-sections";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetClose,
  SheetRegionContent,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

/** The frame width the sidebar shows from: `@min-[860px]/history`. */
const SIDEBAR_FRAME_PX = 860;

/** The sidebar's filters behind a button, where the frame has no room for it. */
export function HistoryFilterDrawer(props: {
  /** The History frame, which the drawer covers the left of. */
  readonly frame: HTMLElement | null;
  readonly onVisibilityChange?: ((visible: boolean) => void) | undefined;
  readonly sections: ReadonlyArray<HistoryFilterSection>;
  /** How many filters are on. */
  readonly count: number;
  readonly onClear: () => void;
}): ReactNode {
  const { count, frame, onVisibilityChange } = props;
  const [open, setOpen] = useState(false);
  // The sidebar takes over once the frame has room for it.
  useEffect(() => {
    if (frame === null) return;
    const report = () => {
      const beside = frame.clientWidth >= SIDEBAR_FRAME_PX;
      if (beside && open) setOpen(false);
      onVisibilityChange?.(beside || open);
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(frame);
    return () => {
      observer.disconnect();
      onVisibilityChange?.(false);
    };
  }, [frame, open, onVisibilityChange]);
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
        <DrawerFilters
          sections={props.sections}
          count={count}
          onClear={props.onClear}
        />
      </SheetRegionContent>
    </Sheet>
  );
}

/** What is on screen while the drawer is open: the sections, or one's whole list. */
function DrawerFilters(props: {
  readonly sections: ReadonlyArray<HistoryFilterSection>;
  readonly count: number;
  readonly onClear: () => void;
}): ReactNode {
  const { sections } = props;
  const [browsing, setBrowsing] = useState<{
    readonly group: HistoryFilterGroup;
    readonly trigger: RefObject<HTMLButtonElement | null>;
  } | null>(null);
  const browsed = sections.find(({ group }) => group === browsing?.group);
  return (
    <>
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col",
          // Not `inert`: the drawer's Tab loop skips what is invisible, but
          // stops at an inert control.
          browsed !== undefined && "invisible",
        )}
      >
        <div className="flex shrink-0 items-center gap-1 px-4 py-2.5">
          <SheetTitle className="min-w-0 flex-1">Filters</SheetTitle>
          {props.count === 0 ? null : (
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
          <HistoryFilterList
            sections={sections}
            place={{
              kind: "over",
              onBrowse: (group, trigger) => setBrowsing({ group, trigger }),
            }}
          />
        </div>
      </div>
      {browsing === null || browsed === undefined ? null : (
        <HistoryBrowseCover
          section={browsed}
          trigger={browsing.trigger}
          onBack={() => setBrowsing(null)}
        />
      )}
    </>
  );
}

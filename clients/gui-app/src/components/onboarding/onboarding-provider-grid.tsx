import { useLayoutEffect, useRef } from "react";
import {
  ProviderList,
  type ProviderListRow,
} from "@/components/providers/provider-list";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { fitWholeRows } from "@/lib/dom/fit-whole-rows";
import { cn } from "@/lib/utils";

/**
 * Every provider on one scrolling board - no pages, no arrows. The board ends
 * after a whole row of cards, and its scrollbar says there are more.
 *
 * On a phone the same rows become a grouped LIST (see `ProviderList`'s phone
 * shape): fifteen 8.5rem cards is three on screen and a scroll bar for the
 * rest. The breakpoint is read once here, so the rows below take no
 * subscription of their own; the list's own class names exist only in that
 * shape, so the stylesheet needs no media query to reach them.
 */
export function OnboardingProviderGrid(props: {
  readonly rows: readonly ProviderListRow[];
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const phone = useIsMobileViewport();
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null || phone) return;
    return fitWholeRows(scroller, ".onboarding-provider-card");
  }, [phone]);
  return (
    <div
      ref={scrollerRef}
      data-testid="onboarding-provider-grid"
      className={cn(
        "onboarding-provider-scroller min-h-0 w-full flex-1 overflow-y-auto overscroll-contain",
        phone && "no-scrollbar",
      )}
    >
      <ProviderList
        ariaLabel="Coding agent CLIs"
        variant="onboarding"
        rows={props.rows}
        phone={phone}
        className="onboarding-provider-cards w-full"
      />
    </div>
  );
}

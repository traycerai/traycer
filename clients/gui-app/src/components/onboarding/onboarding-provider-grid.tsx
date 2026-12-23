import {
  ProviderList,
  type ProviderListRow,
} from "@/components/providers/provider-list";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";

/**
 * Every provider on one scrolling board - no pages, no arrows. The board fills
 * its panel, so the next row shows its top and fades: there is more below.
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
  const phone = useIsMobileViewport();
  return (
    <div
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

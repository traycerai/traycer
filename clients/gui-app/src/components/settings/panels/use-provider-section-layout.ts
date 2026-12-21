import { useLayoutEffect, useState } from "react";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";

/**
 * Whether a row of tabs fits on one line. The real row stays measurable while
 * a menu stands in for it, so changes to labels, badges or fonts can bring it
 * back. The row measured is the slot's `[data-one-row]` element, else its
 * first child; it must size to its content.
 */
export function useOneRowFit() {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const row =
      slot?.querySelector("[data-one-row]") ?? slot?.firstElementChild;
    if (!slot || !row || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const width = slot.getBoundingClientRect().width;
      if (width > 0) setOverflow(row.getBoundingClientRect().width > width);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(slot);
    observer.observe(row);
    return () => observer.disconnect();
  }, [slot]);
  return {
    overflow,
    slotProps: {
      ref: setSlot,
      className: cn(
        "flex w-full min-w-0 shrink-0",
        overflow && "invisible h-0 overflow-hidden",
      ),
      inert: overflow,
      "aria-hidden": overflow,
    },
  };
}

/**
 * The provider rail and the Settings sidebar can leave little room in a
 * desktop window: the provider tabs become one menu when they do not fit.
 */
export function useProviderSectionLayout() {
  const mobile = useIsMobileViewport();
  const fit = useOneRowFit();
  return {
    mobile,
    dropdown: mobile || fit.overflow,
    slotProps: fit.slotProps,
  };
}

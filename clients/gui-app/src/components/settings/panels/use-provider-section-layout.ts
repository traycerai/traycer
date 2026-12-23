import { useLayoutEffect, useRef, useState } from "react";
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
  useFocusFollowsPicker(slot, overflow);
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

const MENU_TRIGGER = '[data-slot="select-trigger"]';

/**
 * The tabs and the menu that stands in for them are one picker in two shapes,
 * so a keyboard that was in one is in the other after the change. The menu's
 * trigger is drawn beside the slot, somewhere in the slot's own parent.
 */
function useFocusFollowsPicker(
  slot: HTMLDivElement | null,
  overflow: boolean,
): void {
  const heldFocus = useRef(false);
  useLayoutEffect(() => {
    const picker = slot?.parentElement ?? null;
    if (slot === null || picker === null) return;
    // A picker that goes inert or unmounts reports no new holder, so only a
    // focus that lands somewhere else ends the hold.
    const track = (event: FocusEvent): void => {
      const target = event.target;
      heldFocus.current =
        target instanceof Element &&
        (slot.contains(target) || target === menuTrigger(picker, slot));
    };
    const { ownerDocument } = slot;
    ownerDocument.addEventListener("focusin", track);
    return () => ownerDocument.removeEventListener("focusin", track);
  }, [slot]);
  useLayoutEffect(() => {
    const picker = slot?.parentElement ?? null;
    if (!heldFocus.current || slot === null || picker === null) return;
    const next = overflow
      ? menuTrigger(picker, slot)
      : slot.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    next?.focus({ preventScroll: true });
  }, [slot, overflow]);
}

/** The menu's trigger: drawn beside the tabs, never inside the picked pane. */
function menuTrigger(picker: Element, slot: Element): HTMLElement | null {
  return (
    [...picker.querySelectorAll<HTMLElement>(MENU_TRIGGER)].find(
      (trigger) =>
        !slot.contains(trigger) &&
        trigger.closest('[role="tabpanel"]') === null,
    ) ?? null
  );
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

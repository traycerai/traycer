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
  const [picker, setPicker] = useState<HTMLDivElement | null>(null);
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
  useFocusFollowsPicker(picker, slot, overflow);
  return {
    overflow,
    /** For the element around the tabs' slot and the menu. */
    pickerProps: { ref: setPicker },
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
 * The tabs and the menu that stands in for them are one picker in two shapes,
 * so a keyboard that was in one is in the other after the change. `picker`
 * holds both shapes and nothing else, and outlives either: on a phone there is
 * no slot.
 */
function useFocusFollowsPicker(
  picker: HTMLElement | null,
  slot: HTMLElement | null,
  overflow: boolean,
): void {
  const heldFocus = useRef(false);
  const menu = slot === null || overflow;
  const drawnAsMenu = useRef(menu);
  useLayoutEffect(() => {
    if (picker === null) return;
    // A shape that goes inert or unmounts reports no new holder, and a dialog
    // then takes the focus onto itself, around the picker. So only a focus or a
    // press that lands somewhere else ends the hold.
    const track = (event: Event): void => {
      const { target } = event;
      if (!(target instanceof Element)) return;
      if (event.type === "focusin" && target.contains(picker)) return;
      heldFocus.current = holdsFocus(picker, target);
    };
    const { ownerDocument } = picker;
    ownerDocument.addEventListener("focusin", track);
    ownerDocument.addEventListener("pointerdown", track);
    return () => {
      ownerDocument.removeEventListener("focusin", track);
      ownerDocument.removeEventListener("pointerdown", track);
    };
  }, [picker]);
  // Every commit: the menu can mount one after the tabs are gone.
  useLayoutEffect(() => {
    if (!heldFocus.current || picker === null) {
      drawnAsMenu.current = menu;
      return;
    }
    const { activeElement } = picker.ownerDocument;
    const lost = activeElement === null || activeElement.contains(picker);
    if (!lost && drawnAsMenu.current === menu) return;
    if (!lost && !holdsFocus(picker, activeElement)) return;
    const next = menu
      ? menuTrigger(picker)
      : (slot.querySelector<HTMLElement>(
          '[role="tab"][aria-selected="true"]',
        ) ?? null);
    if (next === null) {
      // One section, and room for it: neither shape is drawn. From here Tab
      // goes on into the section.
      if (lost) focusItself(picker);
      return;
    }
    drawnAsMenu.current = menu;
    next.focus({ preventScroll: true });
  });
}

function focusItself(picker: HTMLElement): void {
  if (picker.ownerDocument.activeElement === picker) return;
  picker.tabIndex = -1;
  picker.addEventListener("blur", () => picker.removeAttribute("tabindex"), {
    once: true,
  });
  picker.focus({ preventScroll: true });
}

function menuTrigger(picker: Element): HTMLElement | null {
  return picker.querySelector<HTMLElement>('[data-slot="select-trigger"]');
}

/** In the tabs, on the menu, or in the menu's open list, which is portalled. */
function holdsFocus(picker: Element, target: Element): boolean {
  if (picker.contains(target)) return true;
  const listId = menuTrigger(picker)?.getAttribute("aria-controls") ?? null;
  return listId !== null && target.closest('[role="listbox"]')?.id === listId;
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
    pickerProps: fit.pickerProps,
    slotProps: fit.slotProps,
  };
}

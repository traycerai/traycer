import { useEffect, useRef } from "react";
import type { ChatDockLineSection } from "@/components/chat/chat-dock-compact-context";

/**
 * Whether the dock is out of reach: hidden under the keyboard's one-row
 * layout, whose wrapper is inert while it is, or in a tile that is not shown.
 */
export function isDockHidden(dock: HTMLElement): boolean {
  return dock.closest("[inert]") !== null;
}

/**
 * How far a press may travel before its release is a drag, not a click: a
 * mouse barely moves on a click, and a finger drifts on a tap (one that
 * really moves becomes a scroll and cancels the press).
 */
function clickSlopPx(pointerType: string): number {
  return pointerType === "mouse" ? 4 : 12;
}

/**
 * Whether a press landed on its element's own scrollbar rather than its
 * content: dragging or clicking the conversation's scrollbar scrolls it and
 * is no dismissal. Only an axis that overflows has a scrollbar, so a press on
 * the border of a control that does not scroll is still a press outside.
 */
function onOwnScrollbar(target: Element, event: PointerEvent): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const box = target.getBoundingClientRect();
  const x = event.clientX - box.left - target.clientLeft;
  const y = event.clientY - box.top - target.clientTop;
  const scrollsDown = target.scrollHeight > target.clientHeight;
  const scrollsAcross = target.scrollWidth > target.clientWidth;
  return (
    (scrollsDown && target.clientWidth > 0 && x >= target.clientWidth) ||
    (scrollsAcross && target.clientHeight > 0 && y >= target.clientHeight)
  );
}

/**
 * The dock's bare ground: its full-width box and the centred column in it,
 * where nothing but the dock's own background is under the pointer. A press
 * there is outside the open list, as one on the conversation it covers is.
 */
export const CHAT_DOCK_GROUND_ATTRIBUTE = "data-chat-dock-ground";

/** What draws over the chat and keeps its own taps. */
const LAYERED_SURFACES =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]';

/**
 * A press outside the dock closes its open list, and still does what it does
 * where it landed; one in a menu, a dialog or a popover drawn over the chat
 * is theirs. On a phone, focus the tap left on nothing returns to the chip. A
 * scroll is not a tap and leaves it open, and a text selection dragged out of
 * the list started inside it.
 *
 * Where the press STARTED decides it: choosing a tab swaps the list and moves
 * the switcher before the press ends, and a click whose press and release
 * land on different elements goes to their common ancestor, which is
 * outside the dock.
 *
 * Only a primary press closes it, and only through the click that same
 * pointer makes: a right-click makes no click and must not leave a press
 * waiting for the next one, and a keyboard's click (Enter on a chip) carries
 * no pointer at all. A press that travelled before it was released is a
 * drag (a selection, the scrollbar's thumb), and one on an element's own
 * scrollbar is a scroll, so neither closes it. The click is read on its way
 * down, so a control that stops it from bubbling still closes the list, and
 * still acts, once.
 */
export function useOutsidePressCloses(
  dock: HTMLElement | null,
  open: ChatDockLineSection | null,
  phone: boolean,
): void {
  // The pointer whose primary press started outside, until its click. A ref,
  // because the open section is rebuilt on every render and the listeners
  // with it, and a render can land between the press and its click.
  const pressed = useRef<{
    readonly pointerId: number;
    readonly slop: number;
    readonly x: number;
    readonly y: number;
    /** Whether the pointer has travelled past the slop since the press. */
    moved: boolean;
  } | null>(null);
  const closed = open === null;
  useEffect(() => {
    if (closed) pressed.current = null;
  }, [closed]);
  useEffect(() => {
    if (dock === null || open === null) return undefined;
    const doc = dock.ownerDocument;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      pressed.current =
        event.button === 0 &&
        // A dock hidden under the keyboard's one-row layout keeps its open
        // list for when it is back; a tap then is not a dismissal.
        !isDockHidden(dock) &&
        target instanceof Element &&
        // The dock's own bare ground beside an open list is outside it too:
        // it only covers the conversation there.
        (target.hasAttribute(CHAT_DOCK_GROUND_ATTRIBUTE) ||
          !dock.contains(target)) &&
        target.closest(LAYERED_SURFACES) === null &&
        !onOwnScrollbar(target, event)
          ? {
              pointerId: event.pointerId,
              slop: clickSlopPx(event.pointerType),
              x: event.clientX,
              y: event.clientY,
              moved: false,
            }
          : null;
    };
    // A drag that returns to where it started is still a drag: the click it
    // ends in lands at the press point, so the travel is noted on the way.
    const onPointerMove = (event: PointerEvent): void => {
      const from = pressed.current;
      if (from === null || from.moved || event.pointerId !== from.pointerId)
        return;
      if (
        Math.hypot(event.clientX - from.x, event.clientY - from.y) > from.slop
      ) {
        from.moved = true;
      }
    };
    // A scroll that started outside ends here, not in a click.
    const onPointerCancel = (): void => {
      pressed.current = null;
    };
    const onClick = (event: MouseEvent): void => {
      const from = pressed.current;
      pressed.current = null;
      // A keyboard's click (or a scripted one) has no press behind it.
      if (from === null || event.detail === 0) return;
      // Where the click says which pointer made it, it must be the one that
      // pressed outside.
      if (event instanceof PointerEvent && event.pointerId !== from.pointerId)
        return;
      if (
        from.moved ||
        Math.hypot(event.clientX - from.x, event.clientY - from.y) > from.slop
      ) {
        return;
      }
      open.toggle();
      if (!phone) return;
      if (doc.activeElement === null || doc.activeElement === doc.body) {
        dock
          .querySelector<HTMLElement>("[data-dock-phone-chip] button")
          ?.focus();
      }
    };
    doc.addEventListener("pointerdown", onPointerDown, true);
    doc.addEventListener("pointermove", onPointerMove, true);
    doc.addEventListener("pointercancel", onPointerCancel, true);
    doc.addEventListener("click", onClick, true);
    return () => {
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("pointermove", onPointerMove, true);
      doc.removeEventListener("pointercancel", onPointerCancel, true);
      doc.removeEventListener("click", onClick, true);
    };
  }, [dock, open, phone]);
}

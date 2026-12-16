import { useLayoutEffect } from "react";
import {
  useMeasuredElementHeightBy,
  type UseMeasuredElementHeightResult,
} from "@/hooks/ui/use-measured-element-height";

/**
 * The room the pane leaves for a list opened from a chip on the dock's line:
 * the pane's height less everything the lower surfaces draw besides open lists
 * (the line, rows, the queue, the message box) and a small margin at the top.
 * Published by the dock (`useChatDockListRoom`) as this custom property, so
 * every list's outermost box reads it in the CSS of its very first frame,
 * including one that replaces another; nothing measures the list itself.
 */
export const CHAT_DOCK_LIST_ROOM_PROPERTY = "--chat-dock-list-room";

/**
 * The most a list opened from a chip on the dock's line may take: 40% of the
 * window, half the chat pane (the nearest size container, `[data-chat-pane]`),
 * and never more than the room the pane has left, so the chip that opened it
 * stays in the pane. The list scrolls inside it. Outside the dock the room is
 * not published and the first two caps hold.
 */
export const CHAT_DOCK_LIST_MAX_HEIGHT_CLASS =
  "max-h-[min(40vh,50cqh,var(--chat-dock-list-room,100vh))]";

/** What a list leaves between the dock's line and the pane's top edge. */
const LIST_LINE_MARGIN_PX = 8;

/**
 * A part of an open list's surface that is not the list (the phone's switcher
 * over it): it lies over the conversation with the list and takes its share
 * of the room.
 */
export const CHAT_DOCK_LIST_CHROME_ATTRIBUTE = "data-chat-dock-list-chrome";

/**
 * A list a chip opens above the message box lies OVER the conversation: the
 * conversation's bottom inset is the lower surfaces' height without it, so no
 * message moves when the list opens, eases or closes. Rows that expand in
 * place inside the dock are not marked and still make room.
 */
export const CHAT_DOCK_OVERLAY_LIST_ATTRIBUTE = "data-chat-dock-overlay-list";

/**
 * The strip a phone on its side scrolls the dock in. While it has a box of
 * its own, an open list makes room inside it on purpose, so the list counts.
 */
export const CHAT_DOCK_ROOM_STRIP_ATTRIBUTE = "data-chat-dock-room-strip";

const OVERLAY_LIST = `[${CHAT_DOCK_OVERLAY_LIST_ATTRIBUTE}]`;
const ROOM_STRIP = `[${CHAT_DOCK_ROOM_STRIP_ATTRIBUTE}]`;

/**
 * The lower surfaces' drawn height less every open list in them, read in one
 * pass so the two never come from different frames. Rounded to a thousandth
 * of a pixel, so the sum of a list's fractional height and the rest cannot
 * round up to one pixel more than the surfaces had without it. A list in the
 * strip of a phone on its side makes room on purpose, so the inset keeps it
 * (`stripListsCount`); the room a list may take never does, or the list
 * would shrink the room it is sized by.
 */
function heightUnderOpenLists(
  element: Element,
  stripListsCount: boolean,
): number {
  let height = element.getBoundingClientRect().height;
  for (const list of element.querySelectorAll(OVERLAY_LIST)) {
    // A list inside another (the phone's switcher in a worker card) is
    // already counted with it.
    const outer = list.parentElement?.closest(OVERLAY_LIST) ?? null;
    if (outer !== null && element.contains(outer)) continue;
    const strip = list.closest(ROOM_STRIP);
    if (stripListsCount && strip !== null && strip.getClientRects().length > 0)
      continue;
    height -= list.getBoundingClientRect().height;
  }
  return Math.round(height * 1000) / 1000;
}

/**
 * The lower surfaces' height as the conversation's bottom inset takes it: the
 * measured overlay less any open list, held while the tile is concealed
 * (`useMeasuredElementHeightBy`).
 */
export function useLowerSurfacesInsetHeight(
  held: boolean,
): UseMeasuredElementHeightResult {
  return useMeasuredElementHeightBy(held, lowerSurfacesHeightUnderOpenLists);
}

function lowerSurfacesHeightUnderOpenLists(element: Element): number {
  return heightUnderOpenLists(element, true);
}

/**
 * Publishes `CHAT_DOCK_LIST_ROOM_PROPERTY` on the dock: the pane's height less
 * what the lower surfaces hold besides open lists, their chrome and the top
 * margin. It does not depend on which list is open, or on whether one is, so
 * a list's box is clamped from the frame it mounts in and through every frame
 * of its ease. Re-read whenever the lower surfaces or the pane change size.
 */
export function useChatDockListRoom(dock: HTMLElement | null): void {
  useLayoutEffect(() => {
    if (dock === null) return undefined;
    const stack = dock.closest("[data-chat-lower-surfaces-overlay]");
    const pane = dock.closest<HTMLElement>("[data-chat-pane]");
    if (stack === null || pane === null) return undefined;
    const write = (): void => {
      let chrome = 0;
      for (const part of stack.querySelectorAll(
        `[${CHAT_DOCK_LIST_CHROME_ATTRIBUTE}]`,
      )) {
        chrome += part.getBoundingClientRect().height;
      }
      const room =
        pane.clientHeight -
        LIST_LINE_MARGIN_PX -
        heightUnderOpenLists(stack, false) -
        chrome;
      const value = `${String(Math.max(0, Math.floor(room)))}px`;
      // Every frame of a list's ease resizes the stack; the room only moves
      // when the rest of it or the pane does.
      if (dock.style.getPropertyValue(CHAT_DOCK_LIST_ROOM_PROPERTY) === value)
        return;
      dock.style.setProperty(CHAT_DOCK_LIST_ROOM_PROPERTY, value);
    };
    write();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(write);
    observer.observe(stack);
    observer.observe(pane);
    return () => {
      observer.disconnect();
      dock.style.removeProperty(CHAT_DOCK_LIST_ROOM_PROPERTY);
    };
  }, [dock]);
}
